#!/usr/bin/env python3
"""Read-only scanner for local Antigravity MCP servers, plugins, rules, and shared skills.

Reads NO credentials, tokens, or userSettings — only directory names, tool schema
counts, plugin enabled/disabled booleans, rule file paths, and skills.json paths.
"""

import glob
import json
import os

HOME = os.path.expanduser("~")
CONFIG_DIR = os.path.join(HOME, ".gemini", "config")
MCP_DIR = os.path.join(HOME, ".gemini", "antigravity", "mcp")
PLUGINS_DIR = os.path.join(CONFIG_DIR, "plugins")
CONFIG_JSON = os.path.join(CONFIG_DIR, "config.json")
SKILLS_JSON = os.path.join(CONFIG_DIR, "skills.json")
CLAUDE_MD = os.path.join(HOME, ".claude", "CLAUDE.md")


def scan_mcp():
    out = []
    if not os.path.isdir(MCP_DIR):
        return out
    for name in sorted(os.listdir(MCP_DIR)):
        p = os.path.join(MCP_DIR, name)
        if not os.path.isdir(p):
            continue
        tools = len(glob.glob(os.path.join(p, "*.json")))
        out.append({"name": name, "tools": tools, "path": p})
    return out


def scan_plugins():
    states = {}
    try:
        with open(CONFIG_JSON, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        raw_plugins = data.get("plugins")
        if isinstance(raw_plugins, dict):
            for k, v in raw_plugins.items():
                if isinstance(v, dict):
                    if isinstance(v.get("disabled"), bool):
                        states[k] = not v["disabled"]
                    elif isinstance(v.get("enabled"), bool):
                        states[k] = v["enabled"]
    except Exception:
        pass

    out = []
    if os.path.isdir(PLUGINS_DIR):
        for name in sorted(os.listdir(PLUGINS_DIR)):
            p = os.path.join(PLUGINS_DIR, name)
            if not os.path.isdir(p):
                continue
            out.append({"name": name, "enabled": states.get(name, True), "path": p})
    return out


def scan_rules():
    out = []
    if os.path.isfile(CLAUDE_MD):
        out.append({"label": "Global (CLAUDE.md / AGENTS.md)", "path": CLAUDE_MD})
    for p in sorted(glob.glob(os.path.join(PLUGINS_DIR, "*", "rules", "*.md"))):
        plugin = os.path.basename(os.path.dirname(os.path.dirname(p)))
        fname = os.path.basename(p)
        out.append({"label": f"{plugin} · {fname}", "path": p})
    return out


def scan_shared_skills():
    try:
        with open(SKILLS_JSON, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        for entry in data.get("entries", []):
            p = str(entry.get("path", ""))
            if ".claude/skills" in p:
                return True
    except Exception:
        pass
    return False


def main():
    print(json.dumps({
        "mcp": scan_mcp(),
        "plugins": scan_plugins(),
        "rules": scan_rules(),
        "sharedSkills": scan_shared_skills(),
        "configDir": CONFIG_DIR,
    }))


if __name__ == "__main__":
    main()
