import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

// One risk scale, used the same way in the map, the badges, the cards,
// the comparison table and the heatmap. Print colours: olive, mustard,
// burnt orange, brick red, dark wine.
export const LEVEL_COLORS = ['#5F8F3E', '#D9A821', '#CE6A1E', '#B3372A', '#6E1423']
export const LEVEL_NAMES = ['Low', 'Moderate', 'High', 'Severe', 'No Travel']
// Route identity colours, kept apart from the risk scale: the
// recommended route is deep blue, the alternatives ochre and sage.
const REC_COLOR = '#2456A6'
const ALT_COLORS = ['#8A6D3B', '#707A52']

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function mixRgb(a, b, t) {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t))
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`
}

export function fmtEta(iso) {
  const d = new Date(iso)
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function MapView({ result, selectedRoute, heatHour, showHeat }) {
  const mapEl = useRef(null)
  const mapRef = useRef(null)
  const routeLayer = useRef(null)
  const checkpointLayer = useRef(null)
  const heatLayer = useRef(null)
  const heatRenderer = useRef(null)
  const heatMarkers = useRef([])
  const drawFrame = useRef(null)

  // Create the map once, on a pale atlas basemap: Esri World Light
  // Gray base plus its reference layer (roads and place labels), drawn
  // for light maps so labels stay crisp. Tiles render exactly as
  // served, with no CSS filter. CARTO's free basemap now demands an
  // API key and serves watermark tiles without one, so it is not used.
  useEffect(() => {
    if (mapRef.current) return
    const map = L.map(mapEl.current, { zoomControl: false }).setView([39.5, -98.35], 4)
    L.control.zoom({ position: 'bottomright' }).addTo(map)
    const esriAttr =
      'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors'
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      { attribution: esriAttr, maxZoom: 16 }
    ).addTo(map)
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      { attribution: '', maxZoom: 16 }
    ).addTo(map)
    // The heat corridor sits in its own pane below the overlay pane,
    // so routes, checkpoints and labels always draw above it.
    map.createPane('heatPane')
    map.getPane('heatPane').style.zIndex = 350
    heatRenderer.current = L.canvas({ padding: 0.5, pane: 'heatPane' })
    heatLayer.current = L.layerGroup().addTo(map)
    routeLayer.current = L.layerGroup().addTo(map)
    checkpointLayer.current = L.layerGroup().addTo(map)
    mapRef.current = map
  }, [])

  // Routes draw themselves in when a result lands.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !result) return
    if (drawFrame.current) cancelAnimationFrame(drawFrame.current)
    routeLayer.current.clearLayers()
    checkpointLayer.current.clearLayers()

    const bounds = []
    let altIndex = 0
    const lines = result.routes.map((route, i) => {
      const latlngs = route.geometry.map(([lat, lon]) => [lat, lon])
      bounds.push(...latlngs)
      const isRec = route.recommended
      const isSel = selectedRoute === i
      const color = isRec ? REC_COLOR : ALT_COLORS[altIndex++ % ALT_COLORS.length]
      // The recommended route is printed like a main road on a paper
      // map: a pale casing line underneath, then the strong line on
      // top. Alternatives are single flat lines, quieter but distinct.
      let casing = null
      if (isRec) {
        casing = L.polyline([], {
          color: '#FFFFFF', weight: 10, opacity: 0.95,
          lineJoin: 'round', interactive: false,
        }).addTo(routeLayer.current)
      }
      const line = L.polyline([], {
        color,
        weight: isRec ? 5.5 : 3.5,
        opacity: isRec || isSel ? 1 : 0.65,
        lineJoin: 'round',
      })
        .bindTooltip(
          `Route ${route.rank}: ${route.distance_miles} mi, ${route.duration_hours} h` +
            (isRec ? ' (recommended)' : '')
        )
        .addTo(routeLayer.current)
      return { line, casing, latlngs }
    })
    if (bounds.length) {
      if (REDUCED) map.fitBounds(bounds, { padding: [36, 36] })
      else map.flyToBounds(bounds, { padding: [36, 36], duration: 0.9 })
    }

    const drawAll = (progress) => {
      lines.forEach(({ line, casing, latlngs }, i) => {
        const local = REDUCED ? 1 : Math.min(1, Math.max(0, progress * 1.25 - i * 0.12))
        const n = Math.max(2, Math.floor(latlngs.length * local))
        const slice = latlngs.slice(0, n)
        line.setLatLngs(slice)
        if (casing) casing.setLatLngs(slice)
      })
    }
    if (REDUCED) {
      drawAll(1)
    } else {
      const start = performance.now()
      const tick = (now) => {
        const p = Math.min(1, (now - start) / 950)
        drawAll(p)
        if (p < 1) drawFrame.current = requestAnimationFrame(tick)
      }
      drawFrame.current = requestAnimationFrame(tick)
    }

    const route = result.routes[selectedRoute] || result.routes[0]
    // A flat ink ring around the worst checkpoint of the recommended
    // route, so the driver's eye lands on the danger point first.
    if (route.recommended && route.checkpoints.length) {
      const worst = route.checkpoints.reduce((a, b) =>
        b.risk_level > a.risk_level ? b : a
      )
      L.circleMarker([worst.lat, worst.lon], {
        radius: 16,
        color: '#1C1A15',
        weight: 2,
        fill: false,
        interactive: false,
      }).addTo(checkpointLayer.current)
    }
    // Numbered pins in route order, coloured by risk. The number and
    // the popup carry the order and the risk word, so nothing rests
    // on colour alone.
    route.checkpoints.forEach((cp, idx) => {
      const icon = L.divIcon({
        className: 'pin-wrap',
        html: `<div class="pin" style="background:${LEVEL_COLORS[cp.risk_level]}">${idx + 1}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      })
      L.marker([cp.lat, cp.lon], { icon })
        .bindPopup(
          `<div class="pop">` +
            `<div class="pop-head"><span class="dot" style="background:${LEVEL_COLORS[cp.risk_level]}"></span>Checkpoint ${idx + 1}: ${cp.risk_name} risk</div>` +
            `<div>${cp.miles_from_start} miles from start</div>` +
            `<div>ETA ${fmtEta(cp.eta)}</div>` +
            `<div class="pop-grid"><span>Wind</span><b>${cp.wind_mph} mph</b>` +
            `<span>Rain</span><b>${cp.rain_in_hr} in/hr</b>` +
            `<span>Snow</span><b>${cp.snow_in_hr} in/hr</b></div>` +
            `</div>`
        )
        .addTo(checkpointLayer.current)
    })
    return () => { if (drawFrame.current) cancelAnimationFrame(drawFrame.current) }
  }, [result, selectedRoute])

  // Heatmap points live on a canvas renderer in the pane below the
  // routes: cheap to recolour, no DOM churn while the hour changes.
  // Each point is a wide pale blotch under a smaller firmer core, in
  // the flat print colours, so the corridor reads as zones printed on
  // the map and never buries roads, labels or the route line above it.
  useEffect(() => {
    if (!mapRef.current || !heatLayer.current) return
    heatLayer.current.clearLayers()
    heatMarkers.current = []
    if (!result || !showHeat) return
    result.heatmap.points.forEach((p) => {
      const halo = L.circleMarker([p.lat, p.lon], {
        renderer: heatRenderer.current,
        pane: 'heatPane',
        radius: 16,
        stroke: false,
        fillColor: LEVEL_COLORS[p.levels[heatHour]],
        fillOpacity: 0.16,
      }).addTo(heatLayer.current)
      const core = L.circleMarker([p.lat, p.lon], {
        renderer: heatRenderer.current,
        pane: 'heatPane',
        radius: 9,
        stroke: false,
        fillColor: LEVEL_COLORS[p.levels[heatHour]],
        fillOpacity: 0.3,
      }).addTo(heatLayer.current)
      heatMarkers.current.push({
        markers: [halo, core],
        levels: p.levels,
        rgb: hexToRgb(LEVEL_COLORS[p.levels[heatHour]]),
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, showHeat])

  // Hour changes only recolour canvas points, blended over 200ms so
  // the corridor cross-fades between hours instead of snapping. No
  // refetch, no redraw of anything else.
  const heatTween = useRef(null)
  useEffect(() => {
    const entries = heatMarkers.current
    if (!entries.length) return
    const from = entries.map((e) => e.rgb)
    const to = entries.map((e) => hexToRgb(LEVEL_COLORS[e.levels[heatHour]]))
    const apply = (t) => {
      entries.forEach((e, i) => {
        e.rgb = from[i].map((v, k) => v + (to[i][k] - v) * t)
        const col = mixRgb(from[i], to[i], t)
        e.markers.forEach((m) => m.setStyle({ fillColor: col }))
      })
    }
    if (REDUCED) {
      apply(1)
      return
    }
    const start = performance.now()
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 200)
      apply(t)
      if (t < 1) heatTween.current = requestAnimationFrame(tick)
    }
    heatTween.current = requestAnimationFrame(tick)
    return () => {
      if (heatTween.current) cancelAnimationFrame(heatTween.current)
    }
  }, [heatHour])

  return <div ref={mapEl} className="map" />
}
