#!/usr/bin/env bash
# Pull latest NotchNux changes from the tracked git remote (e.g. GitHub) and reinstall.
# Usage:
#   reinstall.sh [--local] [repo-dir]
set -euo pipefail

UUID="notchnux@adityasah.programs"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"
LOCAL_ONLY=0
SRC_DIR=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --local) LOCAL_ONLY=1; shift ;;
        -h|--help)
            echo "Usage: $(basename "$0") [--local] [repo-dir]"
            exit 0
            ;;
        *)
            SRC_DIR="$1"
            shift
            ;;
    esac
done

if [[ -z "$SRC_DIR" ]]; then
    if [[ -f "$EXT_DIR/.source-dir" ]]; then
        SRC_DIR="$(tr -d '\r\n' < "$EXT_DIR/.source-dir")"
    elif [[ -d "$HOME/Projetos/tools/NotchNux/.git" ]]; then
        SRC_DIR="$HOME/Projetos/tools/NotchNux"
    fi
fi

if [[ -z "$SRC_DIR" || ! -d "$SRC_DIR/.git" || ! -f "$SRC_DIR/install.sh" ]]; then
    echo "Could not find NotchNux git repository (checked: ${SRC_DIR:-none})" >&2
    exit 1
fi

BEFORE="$(git -C "$SRC_DIR" rev-parse --short HEAD)"

if [[ "$LOCAL_ONLY" -eq 0 ]]; then
    if [[ -n "$(git -C "$SRC_DIR" status --porcelain)" ]]; then
        echo "Working tree has uncommitted changes; commit or stash first." >&2
        exit 1
    fi
    if upstream="$(git -C "$SRC_DIR" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"; then
        remote="${upstream%%/*}"
        branch="${upstream#*/}"
        git -C "$SRC_DIR" pull --no-rebase "$remote" "$branch"
    else
        branch="$(git -C "$SRC_DIR" rev-parse --abbrev-ref HEAD)"
        remote="$(git -C "$SRC_DIR" remote | grep -E '^(origin|fork)$' | head -n 1 || true)"
        if [[ -z "$remote" ]]; then
            echo "No remote configured for $SRC_DIR" >&2
            exit 1
        fi
        git -C "$SRC_DIR" pull --no-rebase "$remote" "$branch"
    fi
fi

AFTER="$(git -C "$SRC_DIR" rev-parse --short HEAD)"
bash "$SRC_DIR/install.sh" --no-prompt >/dev/null

if [[ "$BEFORE" != "$AFTER" ]]; then
    echo "Updated ${BEFORE} -> ${AFTER} and reinstalled"
else
    echo "Up to date (${AFTER}) and reinstalled"
fi
