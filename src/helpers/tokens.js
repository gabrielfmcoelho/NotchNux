// Claude Code & Antigravity token telemetry helpers — pure, zero GNOME Shell imports.
// Tested directly under `gjs -m tests/tokens-check.js`.

function emptyBucket() {
    return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, turns: 0, cacheHitPct: 0 };
}

function addToBucket(b, r) {
    let inp = Number(r.input) || 0;
    let cr = Number(r.cacheRead) || 0;
    let cw = Number(r.cacheWrite) || 0;
    let out = Number(r.output) || 0;
    b.input += inp;
    b.cacheRead += cr;
    b.cacheWrite += cw;
    b.output += out;
    b.total += inp + cr + cw + out;
    b.turns += 1;
}

function finalizeBucket(b) {
    let promptTotal = b.input + b.cacheRead + b.cacheWrite;
    b.cacheHitPct = promptTotal > 0 ? Math.round((b.cacheRead / promptTotal) * 100) : 0;
    return b;
}

// Parse Claude Code project JSONL text into deduplicated records:
// [{ date, model, input, cacheRead, cacheWrite, output }].
// Streaming chunks share `requestId` or `message.id`; keep the largest output_tokens.
export function parseClaudeJsonl(text) {
    let byId = new Map();
    let noId = [];
    for (let raw of String(text ?? '').split('\n')) {
        let line = raw.trim();
        if (!line || !line.includes('"usage"'))
            continue;
        let d;
        try {
            d = JSON.parse(line);
        } catch (e) {
            continue;
        }
        let msg = d?.message;
        let u = msg?.usage;
        if (!u || typeof u !== 'object')
            continue;
        let rec = {
            date: String(d.timestamp ?? '').slice(0, 10),
            model: String(msg.model || d.requestedModel || 'unknown'),
            input: Number(u.input_tokens) || 0,
            cacheRead: Number(u.cache_read_input_tokens) || 0,
            cacheWrite: Number(u.cache_creation_input_tokens) || 0,
            output: Number(u.output_tokens) || 0,
        };
        let key = d.requestId || msg.id || '';
        if (key) {
            let prev = byId.get(key);
            if (!prev || rec.output >= prev.output)
                byId.set(key, rec);
        } else {
            noId.push(rec);
        }
    }
    return [...byId.values(), ...noId];
}

// Parse Antigravity transcript.jsonl text into records:
// [{ date, model, input, cacheRead, cacheWrite, output }].
export function parseAntigravityJsonl(text) {
    let out = [];
    for (let raw of String(text ?? '').split('\n')) {
        let line = raw.trim();
        if (!line || (!line.includes('"input_tokens"') && !line.includes('"output_tokens"')))
            continue;
        let d;
        try {
            d = JSON.parse(line);
        } catch (e) {
            continue;
        }
        if (typeof d?.input_tokens !== 'number' && typeof d?.output_tokens !== 'number')
            continue;
        out.push({
            date: String(d.created_at ?? '').slice(0, 10),
            model: String(d.model || 'unknown'),
            input: Number(d.input_tokens) || 0,
            cacheRead: Number(d.cache_read_tokens) || 0,
            cacheWrite: 0,
            output: Number(d.output_tokens) || 0,
        });
    }
    return out;
}

// Aggregate records into { today, week, total, byModel }.
export function aggregateTokens(records, todayStr, weekStartStr) {
    let today = emptyBucket();
    let week = emptyBucket();
    let total = emptyBucket();
    let models = new Map();
    for (let r of (records || [])) {
        addToBucket(total, r);
        let inWeek = r.date && r.date >= weekStartStr && r.date <= todayStr;
        let isToday = r.date === todayStr;
        if (inWeek)
            addToBucket(week, r);
        if (isToday)
            addToBucket(today, r);
        if (!models.has(r.model))
            models.set(r.model, emptyBucket());
        addToBucket(models.get(r.model), r);
    }
    let byModel = [...models.entries()]
        .map(([model, b]) => ({ model, ...finalizeBucket(b) }))
        .sort((a, b) => b.total - a.total);
    return {
        today: finalizeBucket(today),
        week: finalizeBucket(week),
        total: finalizeBucket(total),
        byModel,
    };
}

// Compact token count formatter: 0, 842, 12.4k, 1.8M, 12.3M.
export function fmtTokens(n) {
    let v = Number(n) || 0;
    if (v < 1000)
        return String(Math.round(v));
    if (v < 1e6) {
        let k = v / 1000;
        return `${k < 10 ? k.toFixed(1) : Math.round(k)}k`;
    }
    let m = v / 1e6;
    return `${m < 10 ? m.toFixed(1) : Math.round(m)}M`;
}

// Friendly short model names for compact cards.
export function shortModelName(model) {
    let s = String(model ?? 'unknown').trim();
    let claude = s.match(/^claude-([a-z]+)-(\d+)-(\d+)(?:-\d+)?$/i);
    if (claude) {
        let fam = claude[1][0].toUpperCase() + claude[1].slice(1).toLowerCase();
        return `${fam} ${claude[2]}.${claude[3]}`;
    }
    let gem = s.match(/^gemini-(?:\d+-)?([a-z]+)(?:-([a-z]+))?$/i);
    if (gem) {
        let name = gem[1][0].toUpperCase() + gem[1].slice(1).toLowerCase();
        let tier = gem[2] ? ` (${gem[2][0].toUpperCase() + gem[2].slice(1).toLowerCase()})` : '';
        return `Gemini ${name}${tier}`;
    }
    return s;
}

// Safely parse JSON emitted by `src/tools/token-stats.py`.
export function parseTokenReport(text) {
    let d;
    try {
        d = JSON.parse(String(text ?? ''));
    } catch (e) {
        return null;
    }
    if (!d || typeof d !== 'object')
        return null;
    let norm = b => ({
        input: Number(b?.input) || 0,
        cacheRead: Number(b?.cacheRead) || 0,
        cacheWrite: Number(b?.cacheWrite) || 0,
        output: Number(b?.output) || 0,
        total: Number(b?.total) || 0,
        turns: Number(b?.turns) || 0,
        cacheHitPct: Number(b?.cacheHitPct) || 0,
    });
    let normSrc = s => ({
        today: norm(s?.today),
        week: norm(s?.week),
        byModelToday: Array.isArray(s?.byModelToday) ? s.byModelToday : [],
        byModelWeek: Array.isArray(s?.byModelWeek) ? s.byModelWeek : [],
        activeConversations: Number(s?.activeConversations) || 0,
    });
    return {
        today: typeof d.today === 'string' ? d.today : '',
        claude: normSrc(d.claude),
        antigravity: normSrc(d.antigravity),
        combined: { today: norm(d.combined?.today), week: norm(d.combined?.week) },
    };
}
