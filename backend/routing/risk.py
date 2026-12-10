"""Weather risk classification for truck routes.

The thresholds come straight from the assessment brief. Boundary values
belong to the higher class, except the top of the Severe band for rain
(1.00 in/hr) and snow (3.0 in/hr), because the brief defines No Travel
for those as strictly greater than the Severe top.

Levels are integers so routes can be averaged and ranked:
Low 0, Moderate 1, High 2, Severe 3, No Travel 4.
"""

LEVEL_NAMES = ["Low", "Moderate", "High", "Severe", "No Travel"]
LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = range(5)


def rain_mm_to_in(mm_per_hr):
    """Open-Meteo rain is mm/hr. The risk table is in/hr."""
    return mm_per_hr / 25.4


def snow_cm_to_in(cm_per_hr):
    """Open-Meteo snowfall is cm/hr. The risk table is in/hr."""
    return cm_per_hr / 2.54


def classify_wind(mph):
    if mph < 25:
        return LOW
    if mph < 35:
        return MODERATE
    if mph < 45:
        return HIGH
    if mph < 55:
        return SEVERE
    return NO_TRAVEL


def classify_rain(in_per_hr):
    if in_per_hr < 0.10:
        return LOW
    if in_per_hr < 0.25:
        return MODERATE
    if in_per_hr < 0.50:
        return HIGH
    if in_per_hr <= 1.00:
        return SEVERE
    return NO_TRAVEL


def classify_snow(in_per_hr):
    if in_per_hr < 0.5:
        return LOW
    if in_per_hr < 1.0:
        return MODERATE
    if in_per_hr < 2.0:
        return HIGH
    if in_per_hr <= 3.0:
        return SEVERE
    return NO_TRAVEL


def classify(wind_mph, rain_in, snow_in):
    """Worst of the three conditions at one checkpoint."""
    return max(
        classify_wind(wind_mph),
        classify_rain(rain_in),
        classify_snow(snow_in),
    )


def apply_load_rules(level, wind_mph, load_lb):
    """Load rules from the brief. They only ever raise the level.

    - Wind 45 to 54 mph with a load over 30,000 lb: No Travel.
    - Wind 35 to 44 mph with a load over 40,000 lb: Severe.
    - Wind at or over 55 mph is already No Travel for any load in the
      wind table, so it needs no separate rule here.
    """
    if 45 <= wind_mph < 55 and load_lb > 30000:
        return NO_TRAVEL
    if 35 <= wind_mph < 45 and load_lb > 40000:
        return max(level, SEVERE)
    return level


def classify_checkpoint(wind_mph, rain_in, snow_in, load_lb):
    base = classify(wind_mph, rain_in, snow_in)
    return apply_load_rules(base, wind_mph, load_lb)


def rank_key(route):
    """Ranking order for route summary dicts.

    The brief ranks by fewest Severe miles, then fewest High miles, then
    lowest average risk, then shortest travel time. It never mentions
    No Travel miles. Documented assumption: No Travel miles are worse
    than Severe miles, so they are counted first.
    """
    return (
        route["no_travel_miles"],
        route["severe_miles"],
        route["high_miles"],
        route["avg_risk"],
        route["duration_s"],
    )


def rank_routes(routes):
    return sorted(routes, key=rank_key)
