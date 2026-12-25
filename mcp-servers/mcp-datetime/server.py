import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("mcp-datetime")

WEEKDAYS_RU = {
    "понедельник": 0, "понедельника": 0,
    "вторник": 1, "вторника": 1,
    "среда": 2, "среду": 2,
    "четверг": 3, "четверга": 3,
    "пятница": 4, "пятницу": 4,
    "суббота": 5, "субботу": 5,
    "воскресенье": 6, "воскресенья": 6,
}

MONTHS_RU = [
    "", "янв", "фев", "мар", "апр", "май", "июн",
    "июл", "авг", "сен", "окт", "ноя", "дек",
]


def _now_in_tz(timezone: str) -> datetime:
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("UTC")
    return datetime.now(tz)


def _format_label(target_date, today_date) -> str:
    diff = (target_date - today_date).days
    date_part = f"{target_date.day} {MONTHS_RU[target_date.month]}"
    if diff == 0:
        return f"Сегодня, {date_part}"
    if diff == -1:
        return f"Вчера, {date_part}"
    if diff == -2:
        return f"Позавчера, {date_part}"
    if diff == 1:
        return f"Завтра, {date_part}"
    return date_part


@mcp.tool()
def get_current_datetime(timezone: str = "Europe/Kyiv") -> dict:
    """Return current local date, time, and weekday for the user's timezone."""
    now = _now_in_tz(timezone)
    return {
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%H:%M"),
        "weekday": now.strftime("%A"),
        "timezone": timezone,
        "label": _format_label(now.date(), now.date()),
    }


@mcp.tool()
def resolve_relative_date(expression: str, timezone: str = "Europe/Kyiv") -> dict:
    """Resolve relative Russian or English date expressions like 'вчера', 'позавчера', 'завтра', '2 дня назад', or weekday names into YYYY-MM-DD."""
    now = _now_in_tz(timezone)
    today = now.date()
    expr = expression.strip().lower()

    if any(w in expr for w in ("позавчера", "day before yesterday")):
        target = today - timedelta(days=2)
    elif any(w in expr for w in ("вчера", "yesterday")):
        target = today - timedelta(days=1)
    elif any(w in expr for w in ("послезавтра", "day after tomorrow")):
        target = today + timedelta(days=2)
    elif any(w in expr for w in ("завтра", "tomorrow")):
        target = today + timedelta(days=1)
    elif any(w in expr for w in ("сегодня", "today", "сейчас")):
        target = today
    else:
        m = re.search(r"(\d+)\s*(дн|ден|day)", expr)
        if m:
            days = int(m.group(1))
            if any(w in expr for w in ("через", "in ")):
                target = today + timedelta(days=days)
            else:
                target = today - timedelta(days=days)
        else:
            target = today
            for name, wd in WEEKDAYS_RU.items():
                if name in expr:
                    delta = (today.weekday() - wd) % 7
                    if delta == 0:
                        delta = 7
                    target = today - timedelta(days=delta)
                    break

    return {
        "expression": expression,
        "date": target.strftime("%Y-%m-%d"),
        "label": _format_label(target, today),
        "today": today.strftime("%Y-%m-%d"),
    }


if __name__ == "__main__":
    mcp.run()
