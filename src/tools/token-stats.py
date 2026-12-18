#!/usr/bin/env python3
"""Incremental local token usage scanner for Claude Code and Antigravity.

Reads:
  - ~/.claude/projects/*/*.jsonl
  - ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl

Caches per-file byte offsets and daily totals in:
  - ~/.cache/notchnux/token-usage.json

Zero third-party dependencies. Emits JSON to stdout.
"""

import datetime
import glob
import json
import os
import time

HOME = os.path.expanduser("~")
CACHE_PATH = os.path.join(HOME, ".cache", "notchnux", "token-usage.json")
CLAUDE_GLOB = os.path.join(HOME, ".claude", "projects", "*", "*.jsonl")
AGY_GLOB = os.path.join(HOME, ".gemini", "antigravity", "brain", "*", ".system_generated", "logs", "transcript.jsonl")
ACTIVE_WINDOW_S = 30 * 60


def empty_counts():
    return {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0, "turns": 0}


def add_counts(dst, inp, cr, cw, out, turns=1):
    dst["input"] += inp
    dst["cacheRead"] += cr
    dst["cacheWrite"] += cw
    dst["output"] += out
    dst["turns"] += turns


def finalize_bucket(b):
    total = b["input"] + b["cacheRead"] + b["cacheWrite"] + b["output"]
    prompt = b["input"] + b["cacheRead"] + b["cacheWrite"]
    return {
        "input": b["input"],
        "cacheRead": b["cacheRead"],
        "cacheWrite": b["cacheWrite"],
        "output": b["output"],
        "total": total,
        "turns": b["turns"],
        "cacheHitPct": round((b["cacheRead"] / prompt) * 100) if prompt > 0 else 0,
    }


def load_cache():
    try:
        with open(CACHE_PATH, "r", encoding="utf-8") as fp:
            data = json.load(fp)
            if isinstance(data, dict) and data.get("version") == 1 and isinstance(data.get("files"), dict):
                return data
    except Exception:
        pass
    return {"version": 1, "files": {}}


def save_cache(cache):
    try:
        os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
        tmp = CACHE_PATH + f".{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump(cache, fp, separators=(",", ":"))
        os.replace(tmp, CACHE_PATH)
    except Exception:
        pass


def update_file_entry(path, source, prev):
    st = os.stat(path)
    mtime = st.st_mtime
    size = st.st_size
    if prev and prev.get("mtime") == mtime and prev.get("size") == size and prev.get("source") == source:
        return prev

    # Reset if file shrank/rotated or changed format.
    if not prev or prev.get("source") != source or size < prev.get("offset", 0):
        offset = 0
        daily = {}
        seen = {}
    else:
        offset = prev.get("offset", 0)
        daily = prev.get("daily", {})
        seen = prev.get("seen", {})

    with open(path, "rb") as fp:
        fp.seek(offset)
        while True:
            raw = fp.readline()
            if not raw:
                break
            # Stop before a partial trailing line without newline so we retry next run.
            if not raw.endswith(b"\n"):
                break
            offset += len(raw)
            if source == "claude":
                if b'"usage"' not in raw:
                    continue
                try:
                    d = json.loads(raw)
                except Exception:
                    continue
                msg = d.get("message")
                if not isinstance(msg, dict):
                    continue
                u = msg.get("usage")
                if not isinstance(u, dict):
                    continue
                date = str(d.get("timestamp", ""))[:10]
                if len(date) != 10:
                    continue
                model = str(msg.get("model") or d.get("requestedModel") or "unknown")
                inp = int(u.get("input_tokens") or 0)
                cr = int(u.get("cache_read_input_tokens") or 0)
                cw = int(u.get("cache_creation_input_tokens") or 0)
                out = int(u.get("output_tokens") or 0)
                key = str(d.get("requestId") or msg.get("id") or "")
                if key:
                    old = seen.get(key)
                    if old:
                        if out <= old[3]:
                            continue
                        # Replace previous chunk's contribution in its bucket.
                        ob = daily.get(old[0], {}).get(old[1])
                        if ob:
                            add_counts(ob, -old[2], -old[4], -old[5], -old[3], turns=-1)
                    seen[key] = [date, model, inp, out, cr, cw]
                bucket = daily.setdefault(date, {}).setdefault(model, empty_counts())
                add_counts(bucket, inp, cr, cw, out, turns=1)
            else:
                if b'"input_tokens"' not in raw and b'"output_tokens"' not in raw:
                    continue
                try:
                    d = json.loads(raw)
                except Exception:
                    continue
                if not isinstance(d.get("input_tokens"), (int, float)) and not isinstance(d.get("output_tokens"), (int, float)):
                    continue
                date = str(d.get("created_at", ""))[:10]
                if len(date) != 10:
                    continue
                model = str(d.get("model") or "unknown")
                inp = int(d.get("input_tokens") or 0)
                cr = int(d.get("cache_read_tokens") or 0)
                out = int(d.get("output_tokens") or 0)
                bucket = daily.setdefault(date, {}).setdefault(model, empty_counts())
                add_counts(bucket, inp, cr, 0, out, turns=1)

    return {
        "source": source,
        "mtime": mtime,
        "size": size,
        "offset": offset,
        "daily": daily,
        "seen": seen,
    }


def summarize_source(entries, today_str, week_start_str):
    today_b = empty_counts()
    week_b = empty_counts()
    models_today = {}
    models_week = {}
    for e in entries:
        for date, by_model in e.get("daily", {}).items():
            in_week = week_start_str <= date <= today_str
            is_today = date == today_str
            if not in_week and not is_today:
                continue
            for model, c in by_model.items():
                if c.get("turns", 0) <= 0:
                    continue
                if in_week:
                    add_counts(week_b, c["input"], c["cacheRead"], c["cacheWrite"], c["output"], c["turns"])
                    mt = models_week.setdefault(model, empty_counts())
                    add_counts(mt, c["input"], c["cacheRead"], c["cacheWrite"], c["output"], c["turns"])
                if is_today:
                    add_counts(today_b, c["input"], c["cacheRead"], c["cacheWrite"], c["output"], c["turns"])
                    mt = models_today.setdefault(model, empty_counts())
                    add_counts(mt, c["input"], c["cacheRead"], c["cacheWrite"], c["output"], c["turns"])

    def model_list(m):
        rows = [{"model": k, **finalize_bucket(v)} for k, v in m.items()]
        rows.sort(key=lambda r: r["total"], reverse=True)
        return rows[:5]

    return {
        "today": finalize_bucket(today_b),
        "week": finalize_bucket(week_b),
        "byModelToday": model_list(models_today),
        "byModelWeek": model_list(models_week),
    }


def main():
    now_dt = datetime.datetime.now(datetime.timezone.utc)
    today_str = now_dt.strftime("%Y-%m-%d")
    week_start_str = (now_dt - datetime.timedelta(days=6)).strftime("%Y-%m-%d")
    now_ts = time.time()

    cache = load_cache()
    old_files = cache.get("files", {})
    new_files = {}

    claude_entries = []
    for path in glob.glob(CLAUDE_GLOB):
        try:
            entry = update_file_entry(path, "claude", old_files.get(path))
            new_files[path] = entry
            claude_entries.append(entry)
        except Exception:
            continue

    agy_entries = []
    active_agy = 0
    for path in glob.glob(AGY_GLOB):
        try:
            entry = update_file_entry(path, "antigravity", old_files.get(path))
            new_files[path] = entry
            agy_entries.append(entry)
            if (now_ts - entry["mtime"]) <= ACTIVE_WINDOW_S:
                active_agy += 1
        except Exception:
            continue

    cache["files"] = new_files
    save_cache(cache)

    c_sum = summarize_source(claude_entries, today_str, week_start_str)
    a_sum = summarize_source(agy_entries, today_str, week_start_str)
    a_sum["activeConversations"] = active_agy

    def combine(b1, b2):
        out = empty_counts()
        add_counts(out, b1["input"], b1["cacheRead"], b1["cacheWrite"], b1["output"], b1["turns"])
        add_counts(out, b2["input"], b2["cacheRead"], b2["cacheWrite"], b2["output"], b2["turns"])
        return finalize_bucket(out)

    print(json.dumps({
        "today": today_str,
        "claude": c_sum,
        "antigravity": a_sum,
        "combined": {
            "today": combine(c_sum["today"], a_sum["today"]),
            "week": combine(c_sum["week"], a_sum["week"]),
        },
    }))


if __name__ == "__main__":
    main()
