#!/usr/bin/env python3
"""Fast tail-scanner for active Antigravity conversations.

Reads the last 32 KiB of recently modified transcript.jsonl files under
~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl and
prints a JSON array (newest first, up to 8 conversations).
"""

import glob
import json
import os
import re
import time

HOME = os.path.expanduser("~")
AGY_GLOB = os.path.join(HOME, ".gemini", "antigravity", "brain", "*", ".system_generated", "logs", "transcript.jsonl")
ACTIVE_WINDOW_S = 30 * 60
WORKING_STALE_S = 5 * 60
TAIL_BYTES = 32768
MAX_SESSIONS = 8

TOOL_LABELS = {
    "run_command": "Running command",
    "edit_file": "Editing a file",
    "write_file": "Writing a file",
    "read_file": "Reading a file",
    "ask_question": "Waiting for your answer",
    "search_web": "Searching the web",
    "invoke_subagent": "Running subagent",
    "send_message": "Messaging subagent",
    "manage_task": "Managing task",
    "update_focus": "Working",
    "update_steps": "Updating steps",
}


def snippet(text, limit=42):
    cleaned = re.sub(r"<[^>]+>", " ", str(text or ""))
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return ""
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1].rstrip() + "…"


def read_tail_lines(path):
    st = os.stat(path)
    size = st.st_size
    with open(path, "rb") as fp:
        if size > TAIL_BYTES:
            fp.seek(size - TAIL_BYTES)
            fp.readline()  # discard partial first line
        raw = fp.read().decode("utf-8", errors="ignore")
    out = []
    for line in raw.splitlines():
        line = line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                out.append(obj)
        except Exception:
            continue
    return st.st_mtime, out


def scan_one(path, now_s):
    conv_id = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(path))))
    mtime_s, events = read_tail_lines(path)
    age_s = now_s - mtime_s
    if age_s > ACTIVE_WINDOW_S:
        return None

    name = f"Antigravity {conv_id[:6]}"
    model = ""
    tokens = 0
    last_tool = ""
    last_tool_step = -1
    last_user_step = -1
    last = None

    for idx, d in enumerate(events):
        step = d.get("step_index") if isinstance(d.get("step_index"), int) else idx
        if d.get("type") == "USER_INPUT" and isinstance(d.get("content"), str):
            sn = snippet(d["content"])
            if sn:
                name = sn
            last_user_step = step
        if isinstance(d.get("model"), str) and d["model"]:
            model = d["model"]
        if isinstance(d.get("input_tokens"), (int, float)) or isinstance(d.get("output_tokens"), (int, float)):
            tokens = int(d.get("input_tokens") or 0) + int(d.get("cache_read_tokens") or 0) + int(d.get("output_tokens") or 0)
        tcs = d.get("tool_calls")
        if isinstance(tcs, list) and tcs:
            tc = tcs[-1]
            tn = (tc.get("name") or tc.get("tool_name") or "") if isinstance(tc, dict) else ""
            if tn:
                last_tool = str(tn)
                last_tool_step = step
        last = d

    state = "done"
    activity = ""
    if last_tool == "ask_question" and last_tool_step > last_user_step:
        state = "waiting"
        activity = "Waiting for your answer"
    elif age_s <= WORKING_STALE_S and last and (
        last.get("type") in ("USER_INPUT", "SYSTEM_MESSAGE")
        or (last.get("type") == "GENERIC" and last.get("status") == "RUNNING")
        or (last.get("type") == "PLANNER_RESPONSE" and isinstance(last.get("tool_calls"), list) and len(last["tool_calls"]) > 0)
    ):
        state = "working"
        activity = TOOL_LABELS.get(last_tool, f"Using {last_tool}" if last_tool else "Working")

    return {
        "id": conv_id,
        "name": name,
        "state": state,
        "activity": activity,
        "model": model,
        "tokens": tokens,
        "since": int(mtime_s * 1000),
    }


def main():
    now_s = time.time()
    items = []
    for path in glob.glob(AGY_GLOB):
        try:
            row = scan_one(path, now_s)
            if row:
                items.append(row)
        except Exception:
            continue
    items.sort(key=lambda r: r["since"], reverse=True)
    print(json.dumps(items[:MAX_SESSIONS]))


if __name__ == "__main__":
    main()
