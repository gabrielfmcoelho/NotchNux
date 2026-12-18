#!/usr/bin/env bash
# Maintenance scanner and safe user-level cleanup runner for NotchNux.
# Usage:
#   maint.sh scan
#   maint.sh run <routine-id>
set -euo pipefail

UUID="notchnux@adityasah.programs"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"
ACTION="${1:-scan}"
ROUTINE="${2:-}"

dir_size() {
    local d="$1"
    if [[ -d "$d" ]]; then
        du -sh "$d" 2>/dev/null | awk '{print $1}' || true
    fi
}

cmd_scan() {
    local failed_sys="" failed_usr="" stopped_cnt=0 restarting="" docker_reclaim=""
    local go_sz="" uv_sz="" npm_sz="" journal_sz="" dev_setup_dir=""
    local installed_commit="" repo_dir="" repo_commit=""

    if command -v systemctl >/dev/null 2>&1; then
        failed_sys="$(systemctl --failed --no-legend --no-pager --plain 2>/dev/null || true)"
        failed_usr="$(systemctl --user --failed --no-legend --no-pager --plain 2>/dev/null || true)"
    fi

    if command -v docker >/dev/null 2>&1; then
        stopped_cnt="$(docker ps -a --filter 'status=exited' --format '{{.ID}}' 2>/dev/null | wc -l | tr -d ' ' || echo 0)"
        restarting="$(docker ps -a --filter 'status=restarting' --format '{{.Names}}' 2>/dev/null || true)"
        docker_reclaim="$(docker system df --format '{{.Type}}:{{.Reclaimable}}' 2>/dev/null | paste -sd ', ' - || true)"
    fi

    go_sz="$(dir_size "$HOME/.cache/go-build")"
    uv_sz="$(dir_size "$HOME/.cache/uv")"
    npm_sz="$(dir_size "$HOME/.npm/_cacache")"

    if command -v journalctl >/dev/null 2>&1; then
        journal_sz="$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -n 1 || true)"
    fi

    if [[ -d "$HOME/Projetos/tools/dev-setup" ]]; then
        dev_setup_dir="$HOME/Projetos/tools/dev-setup"
    fi

    if [[ -f "$EXT_DIR/.installed-commit" ]]; then
        installed_commit="$(tr -d '\r\n' < "$EXT_DIR/.installed-commit")"
    fi
    if [[ -f "$EXT_DIR/.source-dir" ]]; then
        repo_dir="$(tr -d '\r\n' < "$EXT_DIR/.source-dir")"
    elif [[ -d "$HOME/Projetos/tools/NotchNux/.git" ]]; then
        repo_dir="$HOME/Projetos/tools/NotchNux"
    fi
    if [[ -n "$repo_dir" && -d "$repo_dir/.git" ]]; then
        repo_commit="$(git -C "$repo_dir" rev-parse --short HEAD 2>/dev/null || true)"
    fi

    FAILED_SYS="$failed_sys" \
    FAILED_USR="$failed_usr" \
    STOPPED_CNT="${stopped_cnt:-0}" \
    RESTARTING="$restarting" \
    DOCKER_RECLAIM="$docker_reclaim" \
    GO_SZ="$go_sz" \
    UV_SZ="$uv_sz" \
    NPM_SZ="$npm_sz" \
    JOURNAL_SZ="$journal_sz" \
    DEV_SETUP_DIR="$dev_setup_dir" \
    INSTALLED_COMMIT="$installed_commit" \
    REPO_COMMIT="$repo_commit" \
    python3 - <<'PY'
import json, os, re

def parse_units(text, scope):
    out = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or re.match(r'^UNIT\s+', line, re.I):
            continue
        m = re.match(r'^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$', line)
        if m:
            out.append({"unit": m.group(1), "scope": scope, "sub": m.group(4), "description": m.group(5) or ""})
    return out

restarting = [x.strip() for x in os.environ.get("RESTARTING", "").splitlines() if x.strip()]
inst = os.environ.get("INSTALLED_COMMIT", "")
repo = os.environ.get("REPO_COMMIT", "")
print(json.dumps({
    "failedSystem": parse_units(os.environ.get("FAILED_SYS", ""), "system"),
    "failedUser": parse_units(os.environ.get("FAILED_USR", ""), "user"),
    "stoppedContainers": int(os.environ.get("STOPPED_CNT", "0") or 0),
    "restartingContainers": restarting,
    "dockerReclaimable": os.environ.get("DOCKER_RECLAIM", ""),
    "goCacheSize": os.environ.get("GO_SZ", ""),
    "uvCacheSize": os.environ.get("UV_SZ", ""),
    "npmCacheSize": os.environ.get("NPM_SZ", ""),
    "journalSize": os.environ.get("JOURNAL_SZ", ""),
    "devSetupDir": os.environ.get("DEV_SETUP_DIR", ""),
    "installedCommit": inst,
    "repoCommit": repo,
    "repoBehind": bool(inst and repo and inst != repo),
}))
PY
}

cmd_run() {
    case "$ROUTINE" in
        docker-stop-loops)
            command -v docker >/dev/null 2>&1 || { echo "docker not installed" >&2; exit 1; }
            mapfile -t loops < <(docker ps -a --filter 'status=restarting' --format '{{.Names}}' 2>/dev/null || true)
            if [[ ${#loops[@]} -eq 0 ]]; then
                echo "No restarting containers found"
                return 0
            fi
            docker update --restart=no "${loops[@]}" >/dev/null
            docker stop "${loops[@]}" >/dev/null
            echo "Stopped ${#loops[@]} restarting container(s): ${loops[*]}"
            ;;
        docker-prune-containers)
            command -v docker >/dev/null 2>&1 || { echo "docker not installed" >&2; exit 1; }
            out="$(docker container prune -f 2>&1 | tail -n 1)"
            echo "${out:-Pruned stopped containers}"
            ;;
        docker-prune-images)
            command -v docker >/dev/null 2>&1 || { echo "docker not installed" >&2; exit 1; }
            out="$(docker image prune -f 2>&1 | tail -n 1)"
            echo "${out:-Pruned dangling images}"
            ;;
        go-clean-cache)
            command -v go >/dev/null 2>&1 || { echo "go not installed" >&2; exit 1; }
            go clean -testcache -cache
            echo "Cleaned Go test & build caches"
            ;;
        uv-cache-prune)
            command -v uv >/dev/null 2>&1 || { echo "uv not installed" >&2; exit 1; }
            out="$(uv cache prune 2>&1 | tail -n 1)"
            echo "${out:-Pruned uv cache}"
            ;;
        npm-cache-clean)
            command -v npm >/dev/null 2>&1 || { echo "npm not installed" >&2; exit 1; }
            npm cache clean --force >/dev/null 2>&1
            echo "Cleaned npm cache"
            ;;
        *)
            echo "Unknown routine: $ROUTINE" >&2
            exit 2
            ;;
    esac
}

case "$ACTION" in
    scan) cmd_scan ;;
    run)  cmd_run ;;
    *)
        echo "Usage: $(basename "$0") scan | run <routine-id>" >&2
        exit 2
        ;;
esac
