// One short system alert at a time (volume, charging, headphones, a calendar
// heads-up…), each for its own duration — the pill's answer to the phone's
// little "Charging" / "Connected" islands.
//
// Pure bookkeeping, no actors: the shell asks the queue what to show and when
// it expires. Rules:
//   - An alert of the same kind as the one showing replaces it in place
//     (a stream of volume ticks is one alert whose bar moves).
//   - "Instant" alerts (direct feedback for something the user just did, like
//     a volume key) show at once. Whatever they interrupt goes back to the
//     front of the line, unless it was instant too — stale feedback is dropped.
//   - Everything else waits its turn, one pending entry per kind.

// How long each kind stays up, in ms. A low-battery alert overrides with its
// own `ms`.
export const ALERT_MS = {
    level: 1600,
    power: 3000,
    headphones: 3000,
    calendar: 8000,
    memory: 5000,
    app: 3000,
};

export class AlertQueue {
    constructor() {
        this.current = null;
        this._pending = [];
    }

    static durationOf(alert) {
        return alert.ms ?? ALERT_MS[alert.kind] ?? 3000;
    }

    // Add an alert. Returns 'replace' when the visible alert was updated in
    // place, 'show' when `alert` became the visible one, or null when it was
    // queued (or dropped).
    enqueue(alert) {
        if (this.current && this.current.kind === alert.kind) {
            this.current = alert;
            return 'replace';
        }
        this._pending = this._pending.filter(a => a.kind !== alert.kind);
        if (!this.current) {
            this.current = alert;
            return 'show';
        }
        if (alert.instant) {
            if (!this.current.instant)
                this._pending.unshift(this.current);
            this.current = alert;
            return 'show';
        }
        this._pending.push(alert);
        return null;
    }

    // Can't show anything right now (dashboard open): wait in line.
    defer(alert) {
        this._pending = this._pending.filter(a => a.kind !== alert.kind);
        this._pending.push(alert);
    }

    // Visible alert is done (expired or dismissed).
    dismiss() {
        this.current = null;
    }

    // Pull the next waiting alert, if any and nothing is showing.
    promote() {
        if (this.current || this._pending.length === 0)
            return null;
        this.current = this._pending.shift();
        return this.current;
    }

    // Instant feedback is worthless a moment later: drop any that is waiting
    // (e.g. the dashboard opened over it).
    dropInstant() {
        if (this.current?.instant)
            this.current = null;
        this._pending = this._pending.filter(a => !a.instant);
    }

    // Drop the visible alert and any waiting one of `kind`. Returns whether
    // anything was dropped. (The caller repaints if the visible one went.)
    dropKind(kind) {
        let hit = false;
        if (this.current?.kind === kind) {
            this.current = null;
            hit = true;
        }
        let n = this._pending.length;
        this._pending = this._pending.filter(a => a.kind !== kind);
        return hit || this._pending.length !== n;
    }

    clear() {
        this.current = null;
        this._pending = [];
    }

    get hasPending() {
        return this._pending.length > 0;
    }
}

// Which battery alert (if any) a change in power state deserves. `prev` is
// null on the first reading, which never alerts (no "Charging" at login).
export const LOW_BATTERY_THRESHOLDS = [20, 10];

export function powerAlertFor(prev, next) {
    if (!prev || !next.hasBattery)
        return null;
    if (!prev.onAC && next.onAC)
        return { type: 'charging', level: next.level };
    if (next.onAC || next.level >= prev.level)
        return null;
    let crossed = LOW_BATTERY_THRESHOLDS.some(t => prev.level > t && next.level <= t);
    return crossed ? { type: 'low', level: next.level } : null;
}

// Parse /proc/meminfo into percentages, raw kB values, and swap availability.
export function parseMeminfo(text) {
    let memTotal = 0, memAvailable = 0, swapTotal = 0, swapFree = 0;
    for (let line of (text || '').split('\n')) {
        if (line.startsWith('MemTotal:')) memTotal = Number(line.replace(/\D/g, ''));
        else if (line.startsWith('MemAvailable:')) memAvailable = Number(line.replace(/\D/g, ''));
        else if (line.startsWith('SwapTotal:')) swapTotal = Number(line.replace(/\D/g, ''));
        else if (line.startsWith('SwapFree:')) swapFree = Number(line.replace(/\D/g, ''));
    }
    return {
        ram: memTotal > 0 ? Math.round(((memTotal - memAvailable) / memTotal) * 100) : 0,
        swap: swapTotal > 0 ? Math.round(((swapTotal - swapFree) / swapTotal) * 100) : 0,
        hasSwap: swapTotal > 0,
        sampled: memTotal > 0,
        memTotalKb: memTotal,
        memAvailableKb: memAvailable,
        swapTotalKb: swapTotal,
        swapFreeKb: swapFree,
    };
}

export const MEM_HIGH_PCT = 85;
export const MEM_HIGH_RESET_PCT = 75;
export const MEM_CRIT_PCT = 95;
export const MEM_CRIT_RESET_PCT = 88;

// Decide whether a memory sample deserves an alert, with hysteresis so
// hovering near a threshold doesn't repeat alerts.
// `state` is null on the first sample (records baseline, never alerts at login).
// Returns { alert, state } where `alert` is null or { type: 'high'|'critical', ram, hasSwap }.
export function memoryAlertFor(state, snap) {
    if (!snap || !snap.sampled)
        return { alert: null, state };
    if (!state) {
        return {
            alert: null,
            state: { high: snap.ram >= MEM_HIGH_PCT, critical: snap.ram >= MEM_CRIT_PCT },
        };
    }
    let high = state.high;
    let critical = state.critical;
    let alert = null;

    if (snap.ram <= MEM_HIGH_RESET_PCT)
        high = false;
    if (snap.ram <= MEM_CRIT_RESET_PCT)
        critical = false;

    if (snap.ram >= MEM_CRIT_PCT && !critical) {
        critical = true;
        high = true;
        alert = { type: 'critical', ram: snap.ram, hasSwap: !!snap.hasSwap };
    } else if (snap.ram >= MEM_HIGH_PCT && !high) {
        high = true;
        alert = { type: 'high', ram: snap.ram, hasSwap: !!snap.hasSwap };
    }
    return { alert, state: { high, critical } };
}

export const ALERT_HISTORY_MAX = 15;
const DEDUP_WINDOW_MS = 5000;

// In-memory ring buffer of recent non-instant pill alerts so missed events
// (VPN drops, high RAM, failed units, agent completions) remain reachable.
export class AlertHistory {
    constructor(max = ALERT_HISTORY_MAX) {
        this._max = max;
        this._items = [];
        this._seq = 1;
    }

    record(alert, nowMs = Date.now()) {
        if (!alert || alert.instant || !alert.title)
            return false;
        let head = this._items[0];
        if (head && head.kind === alert.kind && head.title === alert.title
            && head.value === (alert.value || '') && (nowMs - head.at) <= DEDUP_WINDOW_MS) {
            return false;
        }
        this._items.unshift({
            id: this._seq++,
            kind: alert.kind || 'info',
            icon: alert.icon || 'dialog-information-symbolic',
            color: alert.color || '#7aa2ff',
            title: String(alert.title),
            value: alert.value ? String(alert.value) : '',
            at: nowMs,
            onClick: typeof alert.onClick === 'function' ? alert.onClick : null,
            read: false,
        });
        if (this._items.length > this._max)
            this._items.length = this._max;
        return true;
    }

    get items() {
        return [...this._items];
    }

    get unreadCount() {
        return this._items.filter(i => !i.read).length;
    }

    markAllRead() {
        for (let i of this._items)
            i.read = true;
    }

    clear() {
        this._items = [];
    }
}

// Clamp notification peek bodies so multi-line payloads (e.g. Antigravity
// permission notifications with raw scripts) never stretch the notch off-screen.
// For sticky Claude approval banners, preserve exact line breaks up to maxLines.
export function formatPeekBody(body, { sticky = false, maxLines = sticky ? 6 : 3, maxChars = sticky ? 320 : 220 } = {}) {
    let text = String(body ?? '').replace(/\r\n/g, '\n');
    if (!text)
        return '';
    if (sticky) {
        let lines = text.split('\n');
        let clipped = lines.slice(0, maxLines).join('\n');
        if (clipped.length > maxChars)
            clipped = `${clipped.slice(0, maxChars - 1).trimEnd()}…`;
        else if (lines.length > maxLines)
            clipped = `${clipped.trimEnd()}…`;
        return clipped;
    }
    let lines = [];
    let prevBlank = true;
    for (let raw of text.split('\n')) {
        let trimmed = raw.trim();
        if (!trimmed) {
            if (!prevBlank) {
                lines.push('');
                prevBlank = true;
            }
            continue;
        }
        prevBlank = false;
        lines.push(trimmed.length > 80 ? `${trimmed.slice(0, 79).trimEnd()}…` : trimmed);
    }
    while (lines.length && !lines[lines.length - 1])
        lines.pop();
    if (!lines.length)
        return '';
    let nonEmptyTotal = lines.filter(Boolean).length;
    let kept = lines.slice(0, maxLines);
    let nonEmptyKept = kept.filter(Boolean).length;
    let out = kept.join('\n');
    if (out.length > maxChars)
        out = `${out.slice(0, maxChars - 1).trimEnd()}…`;
    let omitted = nonEmptyTotal - nonEmptyKept;
    if (omitted > 0)
        out = `${out}\n(+${omitted} more ${omitted === 1 ? 'line' : 'lines'})`;
    return out;
}
