import asyncio
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app.clients.http import http_client
from app.config import AUTH_SERVICE_URL, DIARY_SERVICE_URL


def _median(vals: list[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return s[mid]
    return (s[mid - 1] + s[mid]) / 2.0


def _today_in_tz(timezone: str) -> tuple[str, str, str]:
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("Europe/Kyiv")
    now = datetime.now(tz)
    return (
        now.strftime("%Y-%m-%d"),
        (now - timedelta(days=1)).strftime("%Y-%m-%d"),
        now.strftime("%H:%M"),
    )


def _format_report_content_for_coach(raw_content: str, max_len: int = 1800) -> str:
    txt = str(raw_content or "").strip()
    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict) and obj.get("version") == 2:
                parts: list[str] = []
                verdict = obj.get("verdict") or {}
                if verdict.get("headline"):
                    parts.append(f"Итог: {verdict['headline']}. {verdict.get('summary', '')}".strip())
                for h in obj.get("highlights") or []:
                    if h.get("text"):
                        parts.append(f"- {h.get('label', '')}: {h['text']}")
                for b in obj.get("blocks") or []:
                    pts = "; ".join(str(p) for p in (b.get("points") or [])[:3])
                    parts.append(f"{b.get('title', '')} ({b.get('metric_tag', '')}): {b.get('takeaway', '')} {pts}".strip())
                plan = obj.get("action_plan") or []
                if plan:
                    steps = "; ".join(f"{s.get('title', '')}: {s.get('detail', '')}" for s in plan[:3])
                    parts.append(f"План: {steps}")
                return "\n".join(parts)[:max_len]
        except Exception:
            pass
    return txt[:max_len]


async def get_progress_reports_impl(user_id: str, limit: int = 3) -> str:
    if not user_id:
        return json.dumps({"reports": [], "error": "missing user context"})
    n = max(1, min(10, int(limit)))
    try:
        r = await http_client.get(
            f"{DIARY_SERVICE_URL}/internal/coach/daily-reports",
            params={"user_id": user_id, "limit": n},
            timeout=5.0,
        )
        if r.status_code != 200:
            return json.dumps({"reports": [], "error": f"status {r.status_code}"})
        reps = r.json().get("reports") or []
        if not reps:
            return json.dumps(
                {"reports": [], "note": "Пользователь ещё не формировал полные разборы питания."},
                ensure_ascii=False,
            )
        compact = [
            {
                "report_date": item.get("report_date"),
                "period_days": item.get("period_days"),
                "metrics": item.get("metrics"),
                "content": _format_report_content_for_coach(str(item.get("content") or ""), 1800),
            }
            for item in reps
        ]
        return json.dumps({"reports": compact}, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"reports": [], "error": str(exc)}, ensure_ascii=False)


async def get_period_analytics_impl(
    user_id: str,
    period_days: int = 14,
    timezone: str = "Europe/Kyiv",
) -> str:
    """Compute exact deterministic nutrition, macro, adherence, weekday/weekend, trend, and activity analytics."""
    if not user_id:
        return json.dumps({"error": "missing user context"})
    p_days = period_days if period_days in (7, 14, 30) else 14
    today_iso, yesterday_iso, local_time = _today_in_tz(timezone)
    end_dt = datetime.strptime(today_iso, "%Y-%m-%d")
    start_dt = end_dt - timedelta(days=p_days - 1)

    async def _fetch_profile():
        try:
            r = await http_client.get(f"{AUTH_SERVICE_URL}/api/profile", headers={"X-User-ID": user_id}, timeout=5.0)
            return r.json() if r.status_code == 200 else {}
        except Exception:
            return {}

    async def _fetch_today():
        try:
            r = await http_client.get(
                f"{DIARY_SERVICE_URL}/api/diary/day",
                params={"date": today_iso},
                headers={"X-User-ID": user_id},
                timeout=5.0,
            )
            return r.json() if r.status_code == 200 else {}
        except Exception:
            return {}

    async def _fetch_history():
        try:
            r = await http_client.get(
                f"{DIARY_SERVICE_URL}/api/diary/history",
                params={"from": start_dt.strftime("%Y-%m-%d"), "to": today_iso},
                headers={"X-User-ID": user_id},
                timeout=8.0,
            )
            if r.status_code == 200:
                payload = r.json()
                if isinstance(payload, dict) and isinstance(payload.get("days"), list):
                    return payload["days"]
                if isinstance(payload, list):
                    return payload
        except Exception:
            pass
        return []

    async def _fetch_prev_reports():
        try:
            r = await http_client.get(
                f"{DIARY_SERVICE_URL}/internal/coach/daily-reports",
                params={"user_id": user_id, "limit": 2},
                timeout=5.0,
            )
            if r.status_code == 200:
                return r.json().get("reports") or []
        except Exception:
            pass
        return []

    profile, today_data, history_days, prev_reports = await asyncio.gather(
        _fetch_profile(),
        _fetch_today(),
        _fetch_history(),
        _fetch_prev_reports(),
    )

    history_days = sorted(history_days, key=lambda d: str(d.get("date") or ""))
    logged_days = [d for d in history_days if float(d.get("eaten_kcal") or 0) > 0]
    n_logged = len(logged_days)

    weight_kg = float((profile or {}).get("weight_kg") or 75.0)
    daily_target = int((profile or {}).get("daily_target_kcal") or (profile or {}).get("tdee") or 2000)
    protein_target_g = round(weight_kg * 1.6)

    kcal_vals = [float(d.get("eaten_kcal") or 0) for d in logged_days]
    prot_vals = [float(d.get("protein_g") or 0) for d in logged_days]
    fat_vals = [float(d.get("fat_g") or 0) for d in logged_days]
    carb_vals = [float(d.get("carbs_g") or 0) for d in logged_days]

    avg_kcal = round(sum(kcal_vals) / n_logged) if n_logged else 0
    median_kcal = round(_median(kcal_vals)) if n_logged else 0
    min_kcal = round(min(kcal_vals)) if n_logged else 0
    max_kcal = round(max(kcal_vals)) if n_logged else 0
    avg_delta_vs_target = avg_kcal - daily_target if n_logged else 0

    low_bound = daily_target * 0.90
    high_bound = daily_target * 1.10
    days_in_target = sum(1 for v in kcal_vals if low_bound <= v <= high_bound)
    days_over_target = sum(1 for v in kcal_vals if v > high_bound)
    days_under_target = sum(1 for v in kcal_vals if v < low_bound)

    avg_protein = round(sum(prot_vals) / n_logged) if n_logged else 0
    avg_fat = round(sum(fat_vals) / n_logged) if n_logged else 0
    avg_carbs = round(sum(carb_vals) / n_logged) if n_logged else 0
    days_hit_protein = sum(1 for v in prot_vals if v >= protein_target_g * 0.85)

    macro_kcal_total = max(1.0, avg_protein * 4 + avg_fat * 9 + avg_carbs * 4)
    protein_pct = round((avg_protein * 4 / macro_kcal_total) * 100) if n_logged else 0
    fat_pct = round((avg_fat * 9 / macro_kcal_total) * 100) if n_logged else 0
    carbs_pct = max(0, 100 - protein_pct - fat_pct) if n_logged else 0

    weekday_kcals: list[float] = []
    weekend_kcals: list[float] = []
    for d in logged_days:
        try:
            dt = datetime.strptime(str(d.get("date")), "%Y-%m-%d")
            if dt.weekday() >= 5:
                weekend_kcals.append(float(d.get("eaten_kcal") or 0))
            else:
                weekday_kcals.append(float(d.get("eaten_kcal") or 0))
        except Exception:
            pass
    weekday_avg = round(sum(weekday_kcals) / len(weekday_kcals)) if weekday_kcals else 0
    weekend_avg = round(sum(weekend_kcals) / len(weekend_kcals)) if weekend_kcals else 0
    weekend_delta = (weekend_avg - weekday_avg) if (weekday_kcals and weekend_kcals) else 0

    half = n_logged // 2
    trend_kcal_delta = 0
    trend_protein_delta = 0
    if half >= 2:
        first_half = logged_days[:half]
        second_half = logged_days[half:]
        fh_kcal = sum(float(d.get("eaten_kcal") or 0) for d in first_half) / len(first_half)
        sh_kcal = sum(float(d.get("eaten_kcal") or 0) for d in second_half) / len(second_half)
        fh_prot = sum(float(d.get("protein_g") or 0) for d in first_half) / len(first_half)
        sh_prot = sum(float(d.get("protein_g") or 0) for d in second_half) / len(second_half)
        trend_kcal_delta = round(sh_kcal - fh_kcal)
        trend_protein_delta = round(sh_prot - fh_prot)

    logged_set = {str(d.get("date")) for d in logged_days}
    streak = 0
    cursor = end_dt
    if cursor.strftime("%Y-%m-%d") not in logged_set:
        cursor = end_dt - timedelta(days=1)
    while cursor.strftime("%Y-%m-%d") in logged_set:
        streak += 1
        cursor -= timedelta(days=1)

    workout_days = sum(1 for d in history_days if float(d.get("burned_kcal") or 0) > 0)
    total_burned = round(sum(float(d.get("burned_kcal") or 0) for d in history_days))
    step_vals = [int(d.get("steps") or 0) for d in history_days if int(d.get("steps") or 0) > 0]
    avg_steps = round(sum(step_vals) / len(step_vals)) if step_vals else 0

    consistency_pct = round((n_logged / p_days) * 100)
    today_summary = (today_data or {}).get("summary") or {}

    prev_cmp = None
    prev_candidate = next((r for r in prev_reports if r.get("report_date") != today_iso), None)
    if prev_candidate and isinstance(prev_candidate.get("metrics"), dict):
        pm = prev_candidate["metrics"]
        prev_avg_kcal = int(pm.get("avg_kcal") or pm.get("avg_kcal_14d") or 0)
        prev_avg_prot = int(pm.get("avg_protein_g") or pm.get("avg_protein_14d") or 0)
        prev_cons = int(pm.get("consistency_pct") or 0)
        prev_cmp = {
            "prev_report_date": prev_candidate.get("report_date"),
            "prev_period_days": prev_candidate.get("period_days", 14),
            "kcal_delta_vs_prev": avg_kcal - prev_avg_kcal if prev_avg_kcal else 0,
            "protein_delta_vs_prev": avg_protein - prev_avg_prot if prev_avg_prot else 0,
            "consistency_delta_vs_prev": consistency_pct - prev_cons if prev_cons else 0,
        }

    metrics = {
        "report_date": today_iso,
        "period_days": p_days,
        "daily_target_kcal": daily_target,
        "protein_target_g": protein_target_g,
        "logged_days": n_logged,
        "consistency_pct": consistency_pct,
        "current_streak_days": streak,
        "avg_kcal": avg_kcal,
        "median_kcal": median_kcal,
        "min_kcal": min_kcal,
        "max_kcal": max_kcal,
        "avg_delta_vs_target": avg_delta_vs_target,
        "days_in_target": days_in_target,
        "days_over_target": days_over_target,
        "days_under_target": days_under_target,
        "avg_protein_g": avg_protein,
        "avg_fat_g": avg_fat,
        "avg_carbs_g": avg_carbs,
        "protein_pct": protein_pct,
        "fat_pct": fat_pct,
        "carbs_pct": carbs_pct,
        "days_hit_protein": days_hit_protein,
        "weekday_avg_kcal": weekday_avg,
        "weekend_avg_kcal": weekend_avg,
        "weekend_delta_kcal": weekend_delta,
        "trend_kcal_delta": trend_kcal_delta,
        "trend_protein_delta": trend_protein_delta,
        "workout_days": workout_days,
        "total_burned_kcal": total_burned,
        "avg_steps": avg_steps,
        "today_eaten_kcal": round(float(today_summary.get("eaten_kcal") or 0)),
        "today_protein_g": round(float(today_summary.get("protein_g") or 0)),
        "today_burned_kcal": round(float(today_summary.get("burned_kcal") or 0)),
    }

    return json.dumps(
        {
            "today": today_iso,
            "yesterday": yesterday_iso,
            "local_time": local_time,
            "period_days": p_days,
            "profile": profile or {},
            "analytics": metrics,
            "vs_previous_report": prev_cmp,
            "today_diary": {
                "date": today_iso,
                "summary": today_summary,
                "meals": [
                    {
                        "id": m.get("id"),
                        "title": m.get("title") or "",
                        "kcal": round(float(m.get("total_kcal") or 0)),
                        "p": round(float(m.get("protein_g") or 0)),
                    }
                    for m in (today_data.get("meals") or [])
                ],
                "workouts": [
                    {
                        "id": w.get("id"),
                        "title": w.get("title") or "",
                        "duration_min": int(w.get("duration_min") or 0),
                        "burned_kcal": round(float(w.get("burned_kcal") or 0)),
                    }
                    for w in (today_data.get("workouts") or [])
                ],
            },
        },
        ensure_ascii=False,
    )
