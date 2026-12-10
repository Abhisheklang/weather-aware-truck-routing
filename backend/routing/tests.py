from django.test import SimpleTestCase

from . import risk


class WindBoundaryTests(SimpleTestCase):
    def test_boundaries(self):
        cases = [
            (0, risk.LOW), (24.9, risk.LOW),
            (25, risk.MODERATE), (34.9, risk.MODERATE),
            (35, risk.HIGH), (44.9, risk.HIGH),
            (45, risk.SEVERE), (54.9, risk.SEVERE),
            (55, risk.NO_TRAVEL), (80, risk.NO_TRAVEL),
        ]
        for mph, expected in cases:
            with self.subTest(mph=mph):
                self.assertEqual(risk.classify_wind(mph), expected)


class RainBoundaryTests(SimpleTestCase):
    def test_boundaries(self):
        cases = [
            (0.0, risk.LOW), (0.09, risk.LOW),
            (0.10, risk.MODERATE), (0.24, risk.MODERATE),
            (0.25, risk.HIGH), (0.49, risk.HIGH),
            (0.50, risk.SEVERE), (1.00, risk.SEVERE),
            (1.01, risk.NO_TRAVEL), (2.5, risk.NO_TRAVEL),
        ]
        for rate, expected in cases:
            with self.subTest(rate=rate):
                self.assertEqual(risk.classify_rain(rate), expected)


class SnowBoundaryTests(SimpleTestCase):
    def test_boundaries(self):
        cases = [
            (0.0, risk.LOW), (0.49, risk.LOW),
            (0.5, risk.MODERATE), (0.99, risk.MODERATE),
            (1.0, risk.HIGH), (1.99, risk.HIGH),
            (2.0, risk.SEVERE), (3.0, risk.SEVERE),
            (3.01, risk.NO_TRAVEL), (5.0, risk.NO_TRAVEL),
        ]
        for rate, expected in cases:
            with self.subTest(rate=rate):
                self.assertEqual(risk.classify_snow(rate), expected)


class WorstOfThreeTests(SimpleTestCase):
    def test_worst_condition_wins(self):
        self.assertEqual(risk.classify(10, 0.0, 0.0), risk.LOW)
        self.assertEqual(risk.classify(10, 0.30, 0.0), risk.HIGH)
        self.assertEqual(risk.classify(10, 0.0, 2.5), risk.SEVERE)
        self.assertEqual(risk.classify(60, 0.30, 0.0), risk.NO_TRAVEL)


class LoadRuleTests(SimpleTestCase):
    def test_wind_45_to_54_over_30000_is_no_travel(self):
        self.assertEqual(
            risk.classify_checkpoint(50, 0.0, 0.0, 30001), risk.NO_TRAVEL)
        self.assertEqual(
            risk.classify_checkpoint(45, 0.0, 0.0, 45000), risk.NO_TRAVEL)

    def test_wind_45_to_54_at_exactly_30000_stays_severe(self):
        self.assertEqual(
            risk.classify_checkpoint(50, 0.0, 0.0, 30000), risk.SEVERE)

    def test_wind_35_to_44_over_40000_is_severe(self):
        self.assertEqual(
            risk.classify_checkpoint(40, 0.0, 0.0, 40001), risk.SEVERE)
        self.assertEqual(
            risk.classify_checkpoint(35, 0.0, 0.0, 60000), risk.SEVERE)

    def test_wind_35_to_44_at_exactly_40000_stays_high(self):
        self.assertEqual(
            risk.classify_checkpoint(40, 0.0, 0.0, 40000), risk.HIGH)

    def test_light_load_keeps_base_level(self):
        self.assertEqual(
            risk.classify_checkpoint(50, 0.0, 0.0, 10000), risk.SEVERE)
        self.assertEqual(
            risk.classify_checkpoint(40, 0.0, 0.0, 10000), risk.HIGH)

    def test_load_rules_never_lower_a_level(self):
        # Heavy rain alone is No Travel; a light load must not soften it.
        self.assertEqual(
            risk.classify_checkpoint(40, 1.50, 0.0, 10000), risk.NO_TRAVEL)


class ConversionTests(SimpleTestCase):
    def test_rain_mm_to_in(self):
        self.assertAlmostEqual(risk.rain_mm_to_in(25.4), 1.0)
        self.assertAlmostEqual(risk.rain_mm_to_in(2.54), 0.10)
        self.assertAlmostEqual(risk.rain_mm_to_in(0.0), 0.0)

    def test_snow_cm_to_in(self):
        self.assertAlmostEqual(risk.snow_cm_to_in(2.54), 1.0)
        self.assertAlmostEqual(risk.snow_cm_to_in(7.62), 3.0)
        self.assertAlmostEqual(risk.snow_cm_to_in(0.0), 0.0)


def _route(no_travel=0.0, severe=0.0, high=0.0, avg=0.0, duration=1000):
    return {"no_travel_miles": no_travel, "severe_miles": severe,
            "high_miles": high, "avg_risk": avg, "duration_s": duration}


class RankingTests(SimpleTestCase):
    def test_no_travel_miles_rank_first(self):
        calm_long = _route(no_travel=0, severe=50, duration=500)
        one_bad_mile = _route(no_travel=1, severe=0, duration=100)
        ranked = risk.rank_routes([one_bad_mile, calm_long])
        self.assertIs(ranked[0], calm_long)

    def test_severe_then_high_then_avg_then_duration(self):
        a = _route(severe=10, high=0, avg=0, duration=1)
        b = _route(severe=5, high=90, avg=3, duration=9)
        self.assertIs(risk.rank_routes([a, b])[0], b)

        c = _route(severe=5, high=10, avg=0, duration=1)
        d = _route(severe=5, high=20, avg=0, duration=1)
        self.assertIs(risk.rank_routes([d, c])[0], c)

        e = _route(severe=5, high=10, avg=1.0, duration=1)
        f = _route(severe=5, high=10, avg=0.5, duration=99)
        self.assertIs(risk.rank_routes([e, f])[0], f)

        g = _route(severe=5, high=10, avg=0.5, duration=50)
        h = _route(severe=5, high=10, avg=0.5, duration=80)
        self.assertIs(risk.rank_routes([h, g])[0], g)
