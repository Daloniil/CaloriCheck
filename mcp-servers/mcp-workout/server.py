from mcp.server.fastmcp import FastMCP

mcp = FastMCP("mcp-workout")

# MET values (Metabolic Equivalent of Task)
ACTIVITY_METS = {
    "running": (8.5, "cardio"),
    "бег": (8.5, "cardio"),
    "jogging": (7.0, "cardio"),
    "пробежка": (7.0, "cardio"),
    "walking": (3.8, "cardio"),
    "ходьба": (3.8, "cardio"),
    "прогулка": (3.3, "cardio"),
    "cycling": (7.5, "cardio"),
    "велосипед": (7.5, "cardio"),
    "swimming": (8.0, "cardio"),
    "плавание": (8.0, "cardio"),
    "gym": (5.5, "strength"),
    "зал": (5.5, "strength"),
    "силовая": (5.5, "strength"),
    "тренажерный": (5.5, "strength"),
    "качалка": (5.5, "strength"),
    "strength": (5.5, "strength"),
    "weights": (5.5, "strength"),
    "hiit": (9.5, "hiit"),
    "кроссфит": (9.0, "hiit"),
    "crossfit": (9.0, "hiit"),
    "бокс": (8.5, "combat"),
    "boxing": (8.5, "combat"),
    "футбол": (7.5, "sport"),
    "football": (7.5, "sport"),
    "баскетбол": (7.0, "sport"),
    "теннис": (7.3, "sport"),
    "йога": (3.0, "mobility"),
    "yoga": (3.0, "mobility"),
    "растяжка": (2.5, "mobility"),
    "пилатес": (3.5, "mobility"),
    "отжимания": (6.0, "strength"),
    "подтягивания": (6.5, "strength"),
    "эллипс": (6.5, "cardio"),
    "гребля": (7.5, "cardio"),
}

INTENSITY_MULT = {
    "light": 0.8,
    "low": 0.8,
    "легкая": 0.8,
    "moderate": 1.0,
    "medium": 1.0,
    "средняя": 1.0,
    "high": 1.25,
    "intense": 1.25,
    "высокая": 1.25,
}


@mcp.tool()
def estimate_workout_calories(
    activity: str,
    duration_min: int,
    weight_kg: float = 75.0,
    intensity: str = "moderate",
) -> dict:
    """Estimate calories burned for a workout using MET values, user weight in kg, duration in minutes, and intensity ('light', 'moderate', 'high')."""
    act_lower = activity.strip().lower()
    met = 5.0
    category = "general"
    for key, (m_val, cat) in ACTIVITY_METS.items():
        if key in act_lower:
            met = m_val
            category = cat
            break

    mult = INTENSITY_MULT.get(intensity.strip().lower(), 1.0)
    effective_met = round(met * mult, 2)
    burned = round(effective_met * max(weight_kg, 30.0) * (max(duration_min, 1) / 60.0), 1)

    return {
        "activity": activity,
        "category": category,
        "duration_min": max(duration_min, 1),
        "weight_kg": weight_kg,
        "intensity": intensity,
        "met": effective_met,
        "burned_kcal": burned,
    }


if __name__ == "__main__":
    mcp.run()
