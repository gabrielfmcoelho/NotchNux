// Antigravity live session helpers — pure, zero GNOME Shell imports.
// Tested directly under `gjs -m tests/antigravity-check.js`.

import { shortModelName } from './tokens.js';

export const AGY_ACTIVE_MS = 30 * 60 * 1000;
export const AGY_WORKING_STALE_MS = 5 * 60 * 1000;

const TOOL_LABELS = {
    run_command: 'Running command',
    edit_file: 'Editing a file',
    write_file: 'Writing a file',
    read_file: 'Reading a file',
    ask_question: 'Waiting for your answer',
    search_web: 'Searching the web',
    invoke_subagent: 'Running subagent',
    send_message: 'Messaging subagent',
    manage_task: 'Managing task',
    update_focus: 'Working',
    update_steps: 'Updating steps',
};

export function describeAgyTool(name) {
    let n = String(name ?? '').trim();
    if (!n)
        return '';
    return TOOL_LABELS[n] ?? `Using ${n}`;
}

function snippet(text, max = 42) {
    let s = String(text ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s)
        return '';
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

// Parse the tail of an Antigravity `transcript.jsonl` into a live session object.
export function parseAntigravitySession(id, tailText, mtimeMs, nowMs = Date.now()) {
    let lines = String(tailText ?? '').split('\n');
    // Skip a possibly partial first line when reading from a tail offset.
    let parsed = [];
    for (let raw of lines) {
        let line = raw.trim();
        if (!line || line[0] !== '{')
            continue;
        try {
            let d = JSON.parse(line);
            if (d && typeof d === 'object')
                parsed.push(d);
        } catch (e) {
            // partial leading line
        }
    }
    let name = `Antigravity ${String(id ?? '').slice(0, 6)}`;
    let model = '';
    let tokens = 0;
    let lastTool = '';
    let lastToolStep = -1;
    let lastUserStep = -1;
    let last = null;
    for (let d of parsed) {
        let idx = Number.isFinite(d.step_index) ? d.step_index : parsed.indexOf(d);
        if (d.type === 'USER_INPUT' && typeof d.content === 'string') {
            let sn = snippet(d.content);
            if (sn)
                name = sn;
            lastUserStep = idx;
        }
        if (typeof d.model === 'string' && d.model)
            model = d.model;
        if (typeof d.input_tokens === 'number' || typeof d.output_tokens === 'number') {
            tokens = (Number(d.input_tokens) || 0) + (Number(d.cache_read_tokens) || 0) + (Number(d.output_tokens) || 0);
        }
        if (Array.isArray(d.tool_calls) && d.tool_calls.length) {
            let tc = d.tool_calls[d.tool_calls.length - 1];
            let tn = typeof tc === 'object' ? (tc?.name ?? tc?.tool_name ?? '') : '';
            if (tn) {
                lastTool = String(tn);
                lastToolStep = idx;
            }
        }
        last = d;
    }

    let fresh = (nowMs - mtimeMs) <= AGY_WORKING_STALE_MS;
    let state = 'done';
    let activity = '';
    if (lastTool === 'ask_question' && lastToolStep > lastUserStep && (nowMs - mtimeMs) <= AGY_ACTIVE_MS) {
        state = 'waiting';
        activity = 'Waiting for your answer';
    } else if (fresh && last && (
        last.type === 'USER_INPUT'
        || last.type === 'SYSTEM_MESSAGE'
        || (last.type === 'GENERIC' && last.status === 'RUNNING')
        || (last.type === 'PLANNER_RESPONSE' && Array.isArray(last.tool_calls) && last.tool_calls.length > 0)
    )) {
        state = 'working';
        activity = describeAgyTool(lastTool) || 'Working';
    }

    return {
        id: String(id ?? ''),
        name,
        state,
        activity,
        model: model ? shortModelName(model) : '',
        tokens,
        since: mtimeMs,
        active: (nowMs - mtimeMs) <= AGY_ACTIVE_MS,
    };
}

// Alert transition for an Antigravity conversation (null on first sight or unchanged).
export function agyAlertFor(prev, next) {
    if (!prev || prev.state === next.state)
        return null;
    if (next.state === 'waiting')
        return { state: 'waiting', title: next.name, value: 'needs your input' };
    if (next.state === 'done' && prev.state === 'working')
        return { state: 'done', title: next.name, value: 'finished' };
    return null;
}

// Safely parse JSON array emitted by `src/tools/agy-sessions.py`.
export function parseAgySessionsReport(text) {
    let arr;
    try {
        arr = JSON.parse(String(text ?? ''));
    } catch (e) {
        return null;
    }
    if (!Array.isArray(arr))
        return null;
    return arr.filter(x => x && typeof x.id === 'string').map(x => ({
        id: x.id,
        name: typeof x.name === 'string' && x.name ? x.name : `Antigravity ${x.id.slice(0, 6)}`,
        state: ['working', 'waiting', 'done'].includes(x.state) ? x.state : 'done',
        activity: typeof x.activity === 'string' ? x.activity : '',
        model: typeof x.model === 'string' ? shortModelName(x.model) : '',
        tokens: Number(x.tokens) || 0,
        since: Number(x.since) || 0,
    }));
}

// Safely parse JSON emitted by `src/tools/agy-config.py`.
export function parseAgyConfigReport(text) {
    let d;
    try {
        d = JSON.parse(String(text ?? ''));
    } catch (e) {
        return null;
    }
    if (!d || typeof d !== 'object')
        return null;
    return {
        mcp: Array.isArray(d.mcp) ? d.mcp.filter(x => x && typeof x.name === 'string') : [],
        plugins: Array.isArray(d.plugins) ? d.plugins.filter(x => x && typeof x.name === 'string') : [],
        rules: Array.isArray(d.rules) ? d.rules.filter(x => x && typeof x.path === 'string') : [],
        sharedSkills: Boolean(d.sharedSkills),
        configDir: typeof d.configDir === 'string' ? d.configDir : '',
    };
}
