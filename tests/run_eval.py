#!/usr/bin/env python3
from __future__ import annotations

"""
CaloriCheck AI Evaluation & QA Dataset Runner.
Runs test datasets from tests/datasets/*.json against the live API using an ephemeral QA user
and cleans up the user afterwards.

Usage:
  python3 tests/run_eval.py                         # run all suites
  python3 tests/run_eval.py --suite 03_edit_delete  # run matching suite(s)
  python3 tests/run_eval.py --case regression       # run matching case id(s)
"""
import argparse
import glob
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

BASE_URL = os.getenv("CALORICHECK_URL", "https://calorivoice.uk").rstrip("/")
UA = {"User-Agent": "CaloriCheck-Eval/1.0", "Content-Type": "application/json"}


def api_req(path: str, method: str = "GET", data: dict | None = None, token: str | None = None) -> tuple[int, dict]:
    headers = dict(UA)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = json.dumps(data, ensure_ascii=False).encode("utf-8") if data is not None else None
    req = urllib.request.Request(BASE_URL + path, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="ignore")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"error": raw}


def create_ephemeral_user(prefix: str) -> tuple[str, str]:
    uname = f"eval_{prefix}_{uuid.uuid4().hex[:6]}"
    st, reg = api_req(
        "/api/auth/register",
        "POST",
        {
            "username": uname,
            "password": "EvalPassword123!",
            "age": 28,
            "height_cm": 180,
            "weight_kg": 80,
            "sex": "male",
        },
    )
    if st not in (200, 201):
        raise RuntimeError(f"Failed to register eval user: {st} {reg}")
    return uname, reg["access_token"]


def cleanup_eval_users() -> None:
    subprocess.run(
        [
            "docker",
            "exec",
            "caloricheck-postgres",
            "psql",
            "-U",
            "caloricheck",
            "-d",
            "caloricheck",
            "-c",
            "DELETE FROM users WHERE username LIKE 'eval_%';",
        ],
        capture_output=True,
        check=False,
    )


def evaluate_case(case: dict) -> dict:
    cid = case["id"]
    tz_name = case.get("timezone", "Europe/Kyiv")
    weight_kg = case.get("weight_kg", 80)
    uname, token = create_ephemeral_user(cid[:8])

    today = datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d")

    # Seed meals/workouts for edit/delete/mixed cases
    for m in case.get("seed_meals", []):
        api_req(
            "/api/diary/meals",
            "POST",
            {
                "entry_date": today,
                "meal_type": m.get("meal_type", "meal"),
                "title": m.get("title", "Приём пищи"),
                "items": m.get("items", []),
                "raw_transcript": "seed",
            },
            token=token,
        )
    for w in case.get("seed_workouts", []):
        api_req(
            "/api/diary/workouts",
            "POST",
            {
                "entry_date": today,
                "title": w.get("title", "Тренировка"),
                "category": w.get("category", "general"),
                "duration_min": w.get("duration_min", 30),
                "burned_kcal": w.get("burned_kcal", 300),
                "metadata": {},
                "raw_transcript": "seed",
            },
            token=token,
        )

    t0 = time.monotonic()
    status, res = api_req(
        "/api/ai/parse-text",
        "POST",
        {"text": case["input"], "timezone": tz_name, "weight_kg": weight_kg},
        token=token,
    )
    elapsed_s = round(time.monotonic() - t0, 2)

    failures: list[str] = []
    exp = case.get("expect", {})

    if status != 200:
        failures.append(f"HTTP {status}: {res}")
    else:
        if "applied" in exp and bool(res.get("applied")) != bool(exp["applied"]):
            failures.append(f"applied={res.get('applied')}, expected {exp['applied']}")

        if "date_offset_days" in exp:
            expected_date = (
                datetime.now(ZoneInfo(tz_name)) + timedelta(days=int(exp["date_offset_days"]))
            ).strftime("%Y-%m-%d")
            if res.get("entry_date") != expected_date:
                failures.append(f"entry_date={res.get('entry_date')}, expected {expected_date}")

        meals = res.get("meals") or []
        workouts = res.get("workouts") or []
        items = [it for m in meals for it in (m.get("items") or [])]
        total_kcal = sum(float(it.get("kcal") or 0) for it in items)
        total_burned = sum(float(w.get("burned_kcal") or 0) for w in workouts)
        updates_cnt = len(res.get("meal_updates") or []) + len(res.get("workout_updates") or [])
        deletes_cnt = len(res.get("meal_deletes") or []) + len(res.get("workout_deletes") or [])

        if "min_meals" in exp and len(meals) < exp["min_meals"]:
            failures.append(f"meals={len(meals)} < {exp['min_meals']}")
        if "min_items" in exp and len(items) < exp["min_items"]:
            failures.append(f"items={len(items)} < {exp['min_items']}")
        if "min_workouts" in exp and len(workouts) < exp["min_workouts"]:
            failures.append(f"workouts={len(workouts)} < {exp['min_workouts']}")
        if "min_updates" in exp and updates_cnt < exp["min_updates"]:
            failures.append(f"updates={updates_cnt} < {exp['min_updates']}")
        if "min_deletes" in exp and deletes_cnt < exp["min_deletes"]:
            failures.append(f"deletes={deletes_cnt} < {exp['min_deletes']}")
        if "kcal_min" in exp and total_kcal < exp["kcal_min"]:
            failures.append(f"kcal={total_kcal:.1f} < {exp['kcal_min']}")
        if "kcal_max" in exp and total_kcal > exp["kcal_max"]:
            failures.append(f"kcal={total_kcal:.1f} > {exp['kcal_max']}")
        if "burned_min" in exp and total_burned < exp["burned_min"]:
            failures.append(f"burned={total_burned:.1f} < {exp['burned_min']}")
        if "burned_max" in exp and total_burned > exp["burned_max"]:
            failures.append(f"burned={total_burned:.1f} > {exp['burned_max']}")
        if "max_duration_s" in exp and elapsed_s > exp["max_duration_s"]:
            failures.append(f"duration={elapsed_s}s > {exp['max_duration_s']}s")

    return {
        "id": cid,
        "name": case["name"],
        "passed": len(failures) == 0,
        "elapsed_s": elapsed_s,
        "summary": res.get("summary") or res.get("assistant_note") or "",
        "failures": failures,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--suite", default="", help="Substring filter for suite filename")
    parser.add_argument("--case", default="", help="Substring filter for case id")
    args = parser.parse_args()

    dataset_files = sorted(glob.glob(os.path.join(os.path.dirname(__file__), "datasets", "*.json")))
    results: list[dict] = []

    try:
        for path in dataset_files:
            if args.suite and args.suite not in os.path.basename(path):
                continue
            with open(path, encoding="utf-8") as f:
                suite = json.load(f)
            print(f"\n=== Suite: {suite['suite']} — {suite['description']} ===")
            for case in suite["cases"]:
                if args.case and args.case not in case["id"]:
                    continue
                r = evaluate_case(case)
                results.append(r)
                mark = "PASS" if r["passed"] else "FAIL"
                print(f"  [{mark}] {r['id']} ({r['elapsed_s']}s) -> {r['summary'][:90]}")
                for fail in r["failures"]:
                    print(f"         ! {fail}")
    finally:
        cleanup_eval_users()

    passed = sum(1 for r in results if r["passed"])
    total = len(results)
    print(f"\n=== TOTAL: {passed}/{total} passed ===")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
