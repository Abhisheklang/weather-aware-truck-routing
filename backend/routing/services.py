"""Calls to the free, no-key APIs and the route building logic.

Routing: OSRM public demo server (light use, about 1 request per second,
no SLA). Geocoding and weather: Open-Meteo, no key.

Weather fallback: Open-Meteo's free quota is weighted by locations and
variables and is counted per IP address, so on a shared-IP host (for
example Render free) other tenants can exhaust it and every forecast
call returns HTTP 429. When that happens, weather falls back to MET
Norway's locationforecast, which also needs no key. Results are cached
in memory for the life of the process, keyed by rounded coordinates.
"""

import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import requests

from . import risk

logger = logging.getLogger(__name__)

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
MET_FORECAST_URL = (
    "https://api.met.no/weatherapi/locationforecast/2.0/compact")
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"

# MET Norway requires a descriptive User-Agent identifying the app.
MET_USER_AGENT = ("weather-aware-truck-routing/1.0 "
                  "(github.com/Abhisheklang/weather-aware-truck-routing)")
MS_TO_MPH = 2.23694

MILES_PER_METER = 0.000621371
EARTH_R_M = 6371000.0

_http = requests.Session()
_http.headers.update({"User-Agent": "spotter-assessment/1.0 (local dev)"})
_local = threading.local()


def _met_session():
    session = getattr(_local, "session", None)
    if session is None:
        session = requests.Session()
        session.headers.update({"User-Agent": MET_USER_AGENT})
        _local.session = session
    return session

# Simple in-memory caches. Key: (lat, lon) rounded, plus hour handling in
# the stored series itself.
_geocode_cache = {}
_forecast_cache = {}

# After Open-Meteo forecast returns 429, skip it entirely for this long
# and go straight to MET Norway. On a shared-IP host the quota stays
# exhausted, so retrying only burns the request budget (this cost a
# gunicorn worker timeout in production). Per-process, monotonic clock.
OPENMETEO_BLOCK_SECONDS = 30 * 60
_openmeteo_blocked_until = 0.0


def _get(url, params, timeout=30, attempts=4, max_delay=20):
    # Upstream free APIs rate-limit under repeated runs (HTTP 429) and
    # occasionally return 5xx. Retry those with backoff instead of
    # failing the whole request; other errors surface immediately.
    last_exc = None
    for attempt in range(attempts):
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
            if attempt < attempts - 1:
                delay = min(2 ** attempt, max_delay)
                resp = getattr(exc, "response", None)
                if resp is not None:
                    retry_after = resp.headers.get("Retry-After")
                    if retry_after and retry_after.isdigit():
                        delay = min(int(retry_after), max_delay)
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


def _cache_key(point):
    # Two decimals is about a kilometre: nearby checkpoints and grid
    # points share one weather series, which cuts fallback calls a lot
    # and changes nothing at weather scale.
    return (round(point[0], 2), round(point[1], 2))


def _fetch_openmeteo(unique_missing, forecast_days):
    """Fetch series for points from Open-Meteo into the cache.

    Raises requests.RequestException if a chunk fails after retries;
    points fetched before the failure stay cached.
    """
    for start in range(0, len(unique_missing), 20):
        chunk = unique_missing[start:start + 20]
        if start:
            time.sleep(0.2)
        lats = ",".join(f"{p[0]:.3f}" for p in chunk)
        lons = ",".join(f"{p[1]:.3f}" for p in chunk)
        data = _get(FORECAST_URL, {
            "latitude": lats,
            "longitude": lons,
            "hourly": "wind_speed_10m,rain,snowfall",
            "wind_speed_unit": "mph",
            "forecast_days": forecast_days,
            "timeformat": "unixtime",
            "timezone": "GMT",
        }, timeout=15, attempts=2, max_delay=2)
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
            _forecast_cache[_cache_key(point)] = series


def _met_series(point):
    """Hourly series for one point from MET Norway locationforecast.

    Compact returns wind_speed in m/s, air_temperature in C and
    precipitation_amount in mm for the next hour (next six hours in
    the later part of the forecast, spread evenly here). It does not
    separate rain from snow, so precipitation at or below 0 C is
    treated as snow and above 0 C as rain. Snow depth uses the usual
    rough 10 to 1 ratio: 1 mm of water is about 1 cm of snow, which
    is what risk.snow_cm_to_in expects.
    """
    last_exc = None
    for attempt in range(2):
        try:
            resp = _met_session().get(
                MET_FORECAST_URL,
                params={"lat": f"{point[0]:.3f}",
                        "lon": f"{point[1]:.3f}"},
                timeout=15,
            )
            resp.raise_for_status()
            break
        except requests.RequestException as exc:
            last_exc = exc
            if attempt < 1:
                time.sleep(1)
    else:
        raise last_exc
    series = {}
    for entry in resp.json()["properties"]["timeseries"]:
        when = datetime.strptime(entry["time"], "%Y-%m-%dT%H:%M:%SZ")
        when = when.replace(tzinfo=timezone.utc)
        data = entry["data"]
        instant = data.get("instant", {}).get("details", {})
        wind_mph = (instant.get("wind_speed") or 0.0) * MS_TO_MPH
        temp_c = instant.get("air_temperature")
        precip_mm = None
        hours = 1
        if "next_1_hours" in data:
            precip_mm = data["next_1_hours"].get(
                "details", {}).get("precipitation_amount")
        elif "next_6_hours" in data:
            total = data["next_6_hours"].get(
                "details", {}).get("precipitation_amount")
            if total is not None:
                precip_mm = total / 6.0
                hours = 6
        if precip_mm is None:
            continue
        if temp_c is not None and temp_c <= 0:
            value = (wind_mph, 0.0, risk.snow_cm_to_in(precip_mm))
        else:
            value = (wind_mph, risk.rain_mm_to_in(precip_mm), 0.0)
        for h in range(hours):
            series[int((when + timedelta(hours=h)).timestamp())] = value
    return series


def _fetch_met(unique_missing):
    """Fetch series for points from MET Norway into the cache.

    One call per point, so points are fetched with a small thread
    pool. Sixteen concurrent calls stays well inside MET Norway's
    published fair-use limits, and points already cached from earlier
    routes or the heatmap grid are not refetched. A point that still
    fails after retries borrows the series of the nearest point that
    succeeded, so one dropped call cannot fail the whole search.
    """
    def fetch(point):
        try:
            return point, _met_series(point)
        except requests.RequestException as exc:
            logger.warning("met.no failed for %s: %s", point, exc)
            return point, None

    # Thin the points before fetching: weather does not change much
    # inside about 25 miles, and one call per point through a slow
    # connection is the whole latency budget. Points not fetched
    # borrow the nearest fetched series below.
    kept = []
    for point in unique_missing:
        if all(_haversine_m(point, k) > 40000 for k in kept):
            kept.append(point)
    logger.info("met.no fetching %s of %s points after thinning",
                len(kept), len(unique_missing))
    with ThreadPoolExecutor(max_workers=16) as pool:
        fetched = list(pool.map(fetch, kept))
    by_point = dict(fetched)
    results = [(point, by_point.get(point)) for point in unique_missing]
    done = [(point, series) for point, series in results if series]
    if not done:
        raise requests.ConnectionError(
            "MET Norway fallback failed for every point")
    for point, series in results:
        if series is None:
            nearest = min(done, key=lambda d: _haversine_m(point, d[0]))
            series = nearest[1]
            logger.debug("met.no point %s using nearest point %s",
                         point, nearest[0])
        _forecast_cache[_cache_key(point)] = series


def _fetch_forecast_series(points, forecast_days):
    """Fetch hourly series for many points, Open-Meteo first.

    Returns a list (same order as points) of dicts mapping unix hour to
    (wind_mph, rain_in, snow_in), already converted to the units the
    risk table uses. If Open-Meteo fails after retries (HTTP 429 on a
    shared-IP host is the known case), the points still missing are
    fetched from MET Norway instead.
    """
    global _openmeteo_blocked_until
    seen = set()
    unique_missing = []
    for p in points:
        key = _cache_key(p)
        if key not in _forecast_cache and key not in seen:
            seen.add(key)
            unique_missing.append(p)
    if unique_missing:
        if time.monotonic() < _openmeteo_blocked_until:
            logger.info("open-meteo rate-limited recently; using "
                        "met.no for %s points", len(unique_missing))
            _fetch_met(unique_missing)
            logger.info("weather provider: met.no (%s points)",
                        len(unique_missing))
            return [_forecast_cache[_cache_key(p)] for p in points]
        try:
            _fetch_openmeteo(unique_missing, forecast_days)
            logger.info("weather provider: open-meteo (%s points)",
                        len(unique_missing))
        except requests.RequestException as exc:
            status = getattr(getattr(exc, "response", None),
                             "status_code", None)
            if status == 429:
                _openmeteo_blocked_until = (
                    time.monotonic() + OPENMETEO_BLOCK_SECONDS)
            remaining = [p for p in unique_missing
                         if _cache_key(p) not in _forecast_cache]
            logger.warning(
                "open-meteo failed (%s); falling back to met.no "
                "for %s points", exc, len(remaining))
            _fetch_met(remaining)
            logger.info("weather provider: met.no (%s points)",
                        len(remaining))
    return [_forecast_cache[_cache_key(p)] for p in points]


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

    Grid: stations along the route about every 50 miles, each with a
    point on the route and one offset about 18 miles to each side.
    Risk here is the plain weather classification (worst of wind, rain,
    snow). Load rules are a checkpoint concept, so they are not applied
    to the grid. All 49 hours ship in one payload so the frontend
    slider never refetches.
    """
    samples = sample_checkpoints(route, 50)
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
