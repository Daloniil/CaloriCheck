import json
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo


async def resolve_relative_date_impl(phrase: str, timezone: str = "Europe/Kyiv") -> str:
    """Resolve a Russian relative date phrase (e.g. 'вчера', '3 дня назад') to YYYY-MM-DD."""
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("Europe/Kyiv")
    now = datetime.now(tz)
    low = phrase.lower().strip()
    delta = 0
    if "позавчера" in low:
        delta = -2
    elif "вчера" in low:
        delta = -1
    elif "завтра" in low:
        delta = 1
    else:
        m = re.search(r"(\d+)\s+дн", low)
        if m:
            delta = -int(m.group(1))
    target = now + timedelta(days=delta)
    return json.dumps({"entry_date": target.strftime("%Y-%m-%d"), "phrase": phrase}, ensure_ascii=False)
