import logging
import math
from datetime import datetime, timezone

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from . import risk, services

logger = logging.getLogger(__name__)

ALLOWED_SPACING = (10, 25, 50)
MAX_PLACE_NAME_CHARS = 200
# Well above any real truck cargo weight, low enough to keep nonsense
# values out of the risk rules.
MAX_LOAD_LB = 200000


@api_view(["POST"])
def routes(request):
    data = request.data
    if not isinstance(data, dict):
        return Response({"error": "Request body must be a JSON object."},
                        status=status.HTTP_400_BAD_REQUEST)
    origin_name = data.get("origin")
    dest_name = data.get("destination")
    if not isinstance(origin_name, str) or not isinstance(dest_name, str):
        return Response({"error": "Origin and destination are both required."},
                        status=status.HTTP_400_BAD_REQUEST)
    origin_name = origin_name.strip()
    dest_name = dest_name.strip()
    if not origin_name or not dest_name:
        return Response({"error": "Origin and destination are both required."},
                        status=status.HTTP_400_BAD_REQUEST)
    if (len(origin_name) > MAX_PLACE_NAME_CHARS
            or len(dest_name) > MAX_PLACE_NAME_CHARS):
        return Response(
            {"error": "Place names must be 200 characters or fewer."},
            status=status.HTTP_400_BAD_REQUEST)

    raw_departure = data.get("departure")
    try:
        departure = datetime.fromisoformat(str(raw_departure).replace("Z", "+00:00"))
        if departure.tzinfo is None:
            departure = departure.replace(tzinfo=timezone.utc)
        departure = departure.astimezone(timezone.utc)
    except (TypeError, ValueError):
        return Response({"error": "Departure must be an ISO date and time."},
                        status=status.HTTP_400_BAD_REQUEST)

    raw_load = data.get("load_weight_lb", 20000)
    raw_spacing = data.get("spacing_miles", 25)
    if isinstance(raw_load, bool) or isinstance(raw_spacing, bool):
        return Response({"error": "Load weight and spacing must be numbers."},
                        status=status.HTTP_400_BAD_REQUEST)
    try:
        load_lb = float(raw_load)
        spacing = int(raw_spacing)
    except (TypeError, ValueError):
        return Response({"error": "Load weight and spacing must be numbers."},
                        status=status.HTTP_400_BAD_REQUEST)
    if not math.isfinite(load_lb) or load_lb < 0 or load_lb > MAX_LOAD_LB:
        return Response(
            {"error": "Load weight must be between 0 and 200,000 lb."},
            status=status.HTTP_400_BAD_REQUEST)
    if spacing not in ALLOWED_SPACING:
        return Response(
            {"error": "Spacing must be one of 10, 25 or 50 miles."},
            status=status.HTTP_400_BAD_REQUEST)

    try:
        o_lat, o_lon, o_label = services.geocode(origin_name)
        d_lat, d_lon, d_label = services.geocode(dest_name)
        raw_routes = services.fetch_three_routes((o_lat, o_lon), (d_lat, d_lon))
    except ValueError as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except Exception:
        logger.exception("route lookup failed")
        return Response(
            {"error": "A routing or weather service did not respond. "
                      "Please try again in a moment."},
            status=status.HTTP_502_BAD_GATEWAY)
    if not raw_routes:
        return Response({"error": "No road route found between these places."},
                        status=status.HTTP_400_BAD_REQUEST)

    # Forecast window must cover the trip and the 48 hour heatmap.
    days_ahead = (departure.date() - datetime.now(timezone.utc).date()).days
    forecast_days = min(16, max(3, days_ahead + 3))

    try:
        built = [services.build_route(r, departure, load_lb, spacing,
                                      forecast_days)
                 for r in raw_routes]
        ranked = risk.rank_routes(built)
        for i, route in enumerate(ranked):
            route["rank"] = i + 1
            route["recommended"] = i == 0
        reason = services.recommendation_reason(ranked[0], ranked[1:])
        ranked[0]["recommendation_reason"] = reason

        winner_raw = raw_routes[built.index(ranked[0])]
        heatmap = services.build_heatmap(winner_raw, departure,
                                          forecast_days)
    except Exception:
        logger.exception("route lookup failed")
        return Response(
            {"error": "A routing or weather service did not respond. "
                      "Please try again in a moment."},
            status=status.HTTP_502_BAD_GATEWAY)

    return Response({
        "origin": {"name": o_label, "lat": o_lat, "lon": o_lon},
        "destination": {"name": d_label, "lat": d_lat, "lon": d_lon},
        "departure": departure.isoformat(),
        "load_weight_lb": load_lb,
        "spacing_miles": spacing,
        "routes": ranked,
        "recommendation_reason": reason,
        "heatmap": heatmap,
    })
