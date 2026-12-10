"""Calls to the free, no-key APIs and the route building logic.

Routing: OSRM public demo server (light use, about 1 request per second,
no SLA). Geocoding and weather: Open-Meteo, no key.

Weather batching: Open-Meteo accepts many locations in one request, so
all checkpoints of one route are fetched in a single call, and the
corridor grid in one more call. Results are cached in memory for the
life of the process, keyed by rounded coordinates and hour.
"""

import logging
import math
import time
from datetime import timedelta

import requests

from . import risk

logger = logging.getLogger(__name__)

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"

MILES_PER_METER = 0.000621371
EARTH_R_M = 6371000.0

_http = requests.Session()
_http.headers.update({"User-Agent": "spotter-assessment/1.0 (local dev)"})

# Simple in-memory caches. Key: (lat, lon) rounded, plus hour handling in
# the stored series itself.
_geocode_cache = {}
_forecast_cache = {}


def _get(url, params, timeout=30):
    # Upstream free APIs rate-limit under repeated runs (HTTP 429) and
    # occasionally return 5xx. Retry those with backoff instead of
    # failing the whole request; other errors surface immediately.
    last_exc = None
    for attempt in range(4):
        try:
            resp = _http.get(url, params=params, timeout=timeout)
            if resp.status_code == 429 or resp.status_code >= 500:
                raise requests.HTTPError(
                    f"{resp.status_code} from upstream", response=resp)
            resp.raise_for_status()
            return resp.json()
        except (requests.HTTPError, requests.ConnectionError,
                requests.Timeout) as exc:
            status = getattr(exc.response, "status_code", None)
            if status is not None and status != 429 and status < 500:
                raise
            last_exc = exc
            logger.warning("upstream %s attempt %s failed: %s",
                           url, attempt + 1, exc)
            if attempt < 3:
                delay = 2 ** attempt
                resp = getattr(exc, "response", None)
                if resp is not None:
                    retry_after = resp.headers.get("Retry-After")
                    if retry_after and retry_after.isdigit():
                        delay = min(int(retry_after), 20)
                time.sleep(delay)
    raise last_exc


def geocode(name):
    """Return (lat, lon, display_name) for a place name."""
    key = name.strip().lower()
    if key in _geocode_cache:
        return _geocode_cache[key]
    data = _get(GEOCODE_URL, {"name": name, "count": 1, "language": "en",
                              "format": "json"})
    results = data.get("results") or []
    if not results:
        raise ValueError(f"Could not find a place called '{name}'.")
    r = results[0]
    label = ", ".join(p for p in [r.get("name"), r.get("admin1"),
                                  r.get("country")] if p)
    out = (r["latitude"], r["longitude"], label)
    _geocode_cache[key] = out
    return out


def _fetch_forecast_series(points, forecast_days):
    """Fetch hourly series for many points in one Open-Meteo call.

    Returns a list (same order as points) of dicts mapping unix hour to
    (wind_mph, rain_in, snow_in), already converted to the units the
    risk table uses.
    """
    missing = [p for p in points
               if (round(p[0], 3), round(p[1], 3)) not in _forecast_cache]
    # Dedupe while keeping order, then fetch in small chunks. One giant
    # multi-location call (the heatmap alone is about 87 points) makes
    # a very long URL and counts heavily against Open-Meteo's free
    # quota, which bites on shared-IP hosts. 20 locations per call
    # with a short pause stays well inside both limits.
    seen = set()
    unique_missing = []
    for p in missing:
        key = (round(p[0], 3), round(p[1], 3))
        if key not in seen:
            seen.add(key)
            unique_missing.append(p)
    for start in range(0, len(unique_missing), 20):
        chunk = unique_missing[start:start + 20]
        if start:
            time.sleep(0.2)
        lats = ",".join(f"{p[0]:.4f}" for p in chunk)
        lons = ",".join(f"{p[1]:.4f}" for p in chunk)
        data = _get(FORECAST_URL, {
            "latitude": lats,
            "longitude": lons,
            "hourly": "wind_speed_10m,rain,snowfall",
            "wind_speed_unit": "mph",
            "forecast_days": forecast_days,
            "timeformat": "unixtime",
            "timezone": "GMT",
        })
        if isinstance(data, dict):
            data = [data]
        for point, loc in zip(chunk, data):
            hourly = loc.get("hourly", {})
            series = {}
            times = hourly.get("time", [])
            winds = hourly.get("wind_speed_10m", [])
            rains = hourly.get("rain", [])
            snows = hourly.get("snowfall", [])
            for i, t in enumerate(times):
                series[int(t)] = (
                    winds[i] or 0.0,
                    risk.rain_mm_to_in(rains[i] or 0.0),
                    risk.snow_cm_to_in(snows[i] or 0.0),
                )
            _forecast_cache[(round(point[0], 3), round(point[1], 3))] = series
    return [_forecast_cache[(round(p[0], 3), round(p[1], 3))] for p in points]


def weather_at(series, when):
    """Weather at the hour bucket containing `when` (a datetime, UTC).

    Falls back to the nearest available hour if the exact hour is
    outside the fetched window.
    """
    ts = int(when.timestamp())
    hour = ts - (ts % 3600)
    if hour in series:
        return series[hour]
    if not series:
        return (0.0, 0.0, 0.0)
    nearest = min(series.keys(), key=lambda h: abs(h - hour))
    return series[nearest]


def _osrm_route(coords):
    """One OSRM request. coords is a list of (lat, lon)."""
    path = ";".join(f"{lon},{lat}" for lat, lon in coords)
    data = _get(f"{OSRM_URL}/{path}", {
        "overview": "full",
        "geometries": "geojson",
        "alternatives": 3,
        "steps": "false",
    })
    if data.get("code") != "Ok":
        raise ValueError("Routing failed for these places.")
    return data.get("routes", [])


def _haversine_m(a, b):
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    dlat, dlon = lat2 - lat1, lon2 - lon1
    h = (math.sin(dlat / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2)
    return 2 * EARTH_R_M * math.asin(math.sqrt(h))


def _route_signature(route):
    coords = route["geometry"]["coordinates"]
    mid = coords[len(coords) // 2]
    return (round(route["distance"]), round(mid[0], 2), round(mid[1], 2))


def fetch_three_routes(origin, destination):
    """Return up to 3 distinct OSRM routes as raw route dicts.

    If alternatives under-deliver, extra options are generated by
    routing through a via point offset to each side of the direct
    line, so the driver still gets 3 choices when the roads allow.
    """
    routes = []
    seen = set()
    for r in _osrm_route([origin, destination]):
        sig = _route_signature(r)
        if sig not in seen:
            seen.add(sig)
            routes.append(r)
    if len(routes) >= 3:
        return routes[:3]

    # Offset via points, one to each side of the origin-destination line.
    (lat1, lon1), (lat2, lon2) = origin, destination
    mid = ((lat1 + lat2) / 2, (lon1 + lon2) / 2)
    dlat, dlon = lat2 - lat1, lon2 - lon1
    length = math.hypot(dlat, dlon) or 1.0
    # Perpendicular unit vector, scaled to about 12% of the trip length.
    off = 0.12 * length
    perp = (-dlon / length * off, dlat / length * off)
    for sign in (1, -1):
        if len(routes) >= 3:
            break
        via = (mid[0] + sign * perp[0], mid[1] + sign * perp[1])
        time.sleep(1.1)  # respect the OSRM demo light-use policy
        try:
            extra = _osrm_route([origin, via, destination])
        except (requests.RequestException, ValueError):
            continue
        for r in extra:
            sig = _route_signature(r)
            if sig not in seen:
                seen.add(sig)
                routes.append(r)
                break
    return routes[:3]


def sample_checkpoints(route, spacing_miles):
    """Sample points along the route geometry every `spacing_miles`.

    Returns a list of dicts with lat, lon, cumulative miles from the
    start, and the fraction of total distance covered (used for ETA).
    The origin and the destination are always included.
    """
    coords = [(lat, lon) for lon, lat in route["geometry"]["coordinates"]]
    total_m = route["distance"]
    total_miles = total_m * MILES_PER_METER
    points = [{"lat": coords[0][0], "lon": coords[0][1],
               "miles": 0.0, "fraction": 0.0}]
    target_m = spacing_miles / MILES_PER_METER
    next_mark = target_m
    travelled = 0.0
    for i in range(1, len(coords)):
        seg = _haversine_m(coords[i - 1], coords[i])
        while travelled + seg >= next_mark and next_mark < total_m:
            frac_in_seg = (next_mark - travelled) / seg if seg else 0.0
            lat = coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * frac_in_seg
            lon = coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * frac_in_seg
            points.append({"lat": lat, "lon": lon,
                           "miles": next_mark * MILES_PER_METER,
                           "fraction": next_mark / total_m})
            next_mark += target_m
        travelled += seg
    points.append({"lat": coords[-1][0], "lon": coords[-1][1],
                   "miles": total_miles, "fraction": 1.0})
    return points


def build_route(route, departure, load_lb, spacing_miles, forecast_days):
    """Turn a raw OSRM route into the full assessed route dict."""
    duration_s = route["duration"]
    total_miles = route["distance"] * MILES_PER_METER
    samples = sample_checkpoints(route, spacing_miles)
    series_list = _fetch_forecast_series(
        [(s["lat"], s["lon"]) for s in samples], forecast_days)

    checkpoints = []
    for sample, series in zip(samples, series_list):
        eta = departure + timedelta(seconds=duration_s * sample["fraction"])
        wind, rain_in, snow_in = weather_at(series, eta)
        level = risk.classify_checkpoint(wind, rain_in, snow_in, load_lb)
        checkpoints.append({
            "lat": sample["lat"],
            "lon": sample["lon"],
            "miles_from_start": round(sample["miles"], 1),
            "eta": eta.isoformat(),
            "wind_mph": round(wind, 1),
            "rain_in_hr": round(rain_in, 3),
            "snow_in_hr": round(snow_in, 3),
            "risk_level": level,
            "risk_name": risk.LEVEL_NAMES[level],
        })

    # Segment miles: each stretch between two checkpoints takes the
    # risk of the checkpoint it starts at (documented assumption).
    miles_by_level = {lvl: 0.0 for lvl in range(5)}
    for a, b in zip(checkpoints, checkpoints[1:]):
        miles_by_level[a["risk_level"]] += b["miles_from_start"] - a["miles_from_start"]

    avg_risk = (sum(c["risk_level"] for c in checkpoints) / len(checkpoints)
                if checkpoints else 0.0)
    geometry = [[lat, lon] for lon, lat in route["geometry"]["coordinates"]]
    return {
        "distance_miles": round(total_miles, 1),
        "duration_s": duration_s,
        "duration_hours": round(duration_s / 3600, 2),
        "geometry": geometry,
        "checkpoints": checkpoints,
        "no_travel_miles": round(miles_by_level[risk.NO_TRAVEL], 1),
        "severe_miles": round(miles_by_level[risk.SEVERE], 1),
        "high_miles": round(miles_by_level[risk.HIGH], 1),
        "moderate_miles": round(miles_by_level[risk.MODERATE], 1),
        "low_miles": round(miles_by_level[risk.LOW], 1),
        "avg_risk": round(avg_risk, 3),
        "worst_level": max((c["risk_level"] for c in checkpoints), default=0),
    }


def build_heatmap(route, departure, forecast_days):
    """Corridor grid with hourly composite risk for hours 0 to 48.

    Grid: stations along the route about every 25 miles, each with a
    point on the route and one offset about 18 miles to each side.
    Risk here is the plain weather classification (worst of wind, rain,
    snow). Load rules are a checkpoint concept, so they are not applied
    to the grid. All 49 hours ship in one payload so the frontend
    slider never refetches.
    """
    samples = sample_checkpoints(route, 25)
    grid_points = []  # (lat, lon)
    for s in samples:
        lat, lon = s["lat"], s["lon"]
        grid_points.append((lat, lon))
        # Rough perpendicular offsets: 0.26 degrees is about 18 miles.
        grid_points.append((lat + 0.26, lon + 0.10))
        grid_points.append((lat - 0.26, lon - 0.10))
    series_list = _fetch_forecast_series(grid_points, forecast_days)
    points_out = []
    for (lat, lon), series in zip(grid_points, series_list):
        levels = []
        for h in range(49):
            when = departure + timedelta(hours=h)
            wind, rain_in, snow_in = weather_at(series, when)
            levels.append(risk.classify(wind, rain_in, snow_in))
        points_out.append({"lat": lat, "lon": lon, "levels": levels})
    return {"hours": list(range(49)), "points": points_out}


def recommendation_reason(winner, others):
    """Plain English reason the winner beat the runner-up."""
    if not others:
        return "It is the only route available for this trip."
    runner = others[0]
    checks = [
        ("no_travel_miles", "fewer miles rated No Travel"),
        ("severe_miles", "fewer Severe miles"),
        ("high_miles", "fewer High miles"),
        ("avg_risk", "a lower average risk"),
        ("duration_s", "a shorter travel time"),
    ]
    for key, phrase in checks:
        if winner[key] < runner[key]:
            if key == "duration_s":
                detail = (f"{winner['duration_hours']} hours vs "
                          f"{round(runner['duration_s'] / 3600, 2)} hours")
            elif key == "avg_risk":
                detail = f"{winner[key]} vs {runner[key]} on the 0 to 4 scale"
            else:
                detail = f"{winner[key]} miles vs {runner[key]} miles"
            return (f"Recommended because it has {phrase} than the next "
                    f"best option ({detail}), with a trip time of "
                    f"{winner['duration_hours']} hours over "
                    f"{winner['distance_miles']} miles.")
    return ("Recommended because it matches the next best option on "
            "weather risk and travel time, and was ranked first overall.")
