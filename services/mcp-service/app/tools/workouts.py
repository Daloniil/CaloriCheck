import json
import re

_MET_TABLE: list[tuple[str, str, float]] = [
    ("бег|пробежк|run|jog", "cardio", 8.8),
    ("ходьб|прогулк|шаг|walk", "cardio", 3.8),
    ("велосипед|велик|сайкл|cycl|bike", "cardio", 7.5),
    ("плаван|бассейн|swim", "cardio", 7.0),
    ("силов|зал|штанга|гантел|качал|тренажер|gym|weight|strength", "strength", 5.5),
    ("кроссфит|hiit|табата|интервал", "hiit", 9.5),
    ("бокс|борьб|единобор|mma|box", "sport", 8.5),
    ("футбол|баскетбол|теннис|волейбол|падел", "sport", 7.2),
    ("йога|растяжк|пилатес|стретчинг|yoga|pilates", "mobility", 3.0),
    ("лыж|сноуборд|коньк", "sport", 7.0),
    ("эллипс|дорожк|степпер|гребл", "cardio", 7.0),
]

_INTENSITY_MULT = {
    "low": 0.8,
    "light": 0.8,
    "moderate": 1.0,
    "medium": 1.0,
    "high": 1.25,
    "vigorous": 1.25,
}


async def estimate_workout_calories_impl(
    activity: str,
    duration_min: int,
    weight_kg: float = 75.0,
    intensity: str = "moderate",
) -> str:
    """Estimate calories burned for a workout using MET formulas."""
    low = activity.lower()
    cat, met = "general", 5.0
    for pattern, c, m in _MET_TABLE:
        if re.search(pattern, low):
            cat, met = c, m
            break
    mult = _INTENSITY_MULT.get(intensity.lower(), 1.0)
    adj_met = round(met * mult, 2)
    burned = round(adj_met * 3.5 * float(weight_kg) / 200.0 * max(1, int(duration_min)), 1)
    return json.dumps(
        {
            "activity": activity,
            "category": cat,
            "duration_min": int(duration_min),
            "burned_kcal": burned,
            "met": adj_met,
        },
        ensure_ascii=False,
    )
