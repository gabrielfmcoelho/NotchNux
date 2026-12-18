// Command-bar parser. Pure: no Shell or GObject imports.
//
//   t buy milk      task            t !call bank   starred task
//   n an idea       note            25 / 25m / 1h  focus session
//   =2*(3+4)        calculator      wea            jump to a tab
//   /bal, /prune    quick command   / / ?          list & search commands
//   anything else   a task

const MIN_FOCUS = 1;
const MAX_FOCUS = 180;

// Recursive-descent arithmetic: + - * / % ^, unary minus, parentheses.
// expr   := term (('+'|'-') term)*
// term   := unary (('*'|'/'|'%') unary)*
// unary  := '-' unary | power
// power  := atom ('^' unary)?        right-associative; binds tighter than a leading '-'
// atom   := number | '(' expr ')'
export function evalMath(expr) {
    const s = String(expr);
    let i = 0;
    const skip = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    const peek = () => { skip(); return i < s.length ? s[i] : null; };
    const bad = () => new Error('Not a number');
    const incomplete = () => new Error('Incomplete expression');

    function expression() {
        let v = term();
        for (let c = peek(); c === '+' || c === '-'; c = peek()) {
            i++;
            const r = term();
            v = c === '+' ? v + r : v - r;
        }
        return v;
    }
    function term() {
        let v = unary();
        for (let c = peek(); c === '*' || c === '/' || c === '%'; c = peek()) {
            i++;
            const r = unary();
            if (c === '*') v *= r;
            else if (r === 0) throw bad();
            else v = c === '/' ? v / r : v % r;
        }
        return v;
    }
    function unary() {
        if (peek() === '-') {
            i++;
            return -unary();
        }
        return power();
    }
    function power() {
        const base = atom();
        if (peek() === '^') {
            i++;
            return Math.pow(base, unary());
        }
        return base;
    }
    function atom() {
        const c = peek();
        if (c === null) throw incomplete();
        if (c === '(') {
            i++;
            const v = expression();
            if (peek() !== ')') throw peek() === null ? incomplete() : bad();
            i++;
            return v;
        }
        const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
        if (!m) throw bad();
        i += m[0].length;
        return parseFloat(m[0]);
    }

    const v = expression();
    if (peek() !== null) throw bad();
    if (!Number.isFinite(v)) throw bad();
    return v;
}

export const QUICK_ACTIONS = [
    { id: 'bal', aliases: ['balanced'], action: 'power', value: 'balanced', label: 'Power mode: Balanced' },
    { id: 'perf', aliases: ['performance'], action: 'power', value: 'performance', label: 'Power mode: Performance' },
    { id: 'saver', aliases: ['powersaver'], action: 'power', value: 'power-saver', label: 'Power mode: Power Saver' },
    { id: 'reinstall', aliases: ['update'], action: 'reinstall', label: 'Pull & reinstall NotchNux' },
    { id: 'maint', aliases: ['maintenance', 'cleanup'], action: 'dev-view', value: 'maint', label: 'Open Maintenance' },
    { id: 'prune', aliases: [], action: 'maint-run', value: 'docker-prune-containers', label: 'Prune stopped Docker containers' },
    { id: 'tokens', aliases: ['usage', 'ai'], action: 'claude-view', value: 'tokens', label: 'Open Claude & Antigravity tokens' },
    { id: 'agy', aliases: ['antigravity', 'agents'], action: 'claude-view', value: 'sessions', label: 'Open Agents (Claude & Antigravity)' },
    { id: 'kb', aliases: ['vault', 'obsidian', 'brain'], action: 'claude-view', value: 'kb', label: 'Open Knowledge Base (dev-kb)' },
    { id: 'kb-embed', aliases: ['embed'], action: 'kb-embed', label: 'Embed all QMD collections (kb + skills + repo-docs)' },
    { id: 'kb-clean', aliases: ['kb-weekly', 'consolidate'], action: 'kb-consolidate', label: 'Run weekly KB consolidation & cleanup' },
    { id: 'graph', aliases: ['kb-graph'], action: 'kb-graph', label: 'Open Obsidian Graph View' },
    { id: 'lint', aliases: ['kb-lint'], action: 'kb-lint', label: 'Run Knowledge Base lint' },
    { id: 'ram', aliases: ['swap', 'memory'], action: 'tab', value: 'system', label: 'Open System meters' },
    { id: 'vpn', aliases: [], action: 'vpn-toggle', label: 'Toggle VPN' },
    { id: 'lock', aliases: [], action: 'system-action', value: 'lock-screen', label: 'Lock screen' },
    { id: 'suspend', aliases: [], action: 'system-action', value: 'suspend', label: 'Suspend computer' },
];

function matchQuickAction(word) {
    const w = word.toLowerCase();
    return QUICK_ACTIONS.find(a => a.id === w || a.aliases.includes(w)) ?? null;
}

export function searchCommands(query, tabs) {
    const q = String(query ?? '').trim().toLowerCase();
    const out = [];
    for (const a of QUICK_ACTIONS) {
        if (!q || a.id.includes(q) || a.aliases.some(al => al.includes(q)) || a.label.toLowerCase().includes(q))
            out.push({ kind: 'action', ...a });
    }
    for (const t of (tabs || [])) {
        const id = String(t.id);
        const label = String(t.label ?? id);
        if (!q || id.toLowerCase().includes(q) || label.toLowerCase().includes(q))
            out.push({ kind: 'tab', id, label });
    }
    return out;
}

function matchTab(word, tabs) {
    if (!/^[a-z]{3,}$/i.test(word)) return null;
    const w = word.toLowerCase();
    const hit = (tabs || []).find(t =>
        String(t.id).toLowerCase().startsWith(w) || String(t.label).toLowerCase().startsWith(w));
    return hit ? hit.id : null;
}

export function parseCommand(text, tabs) {
    const raw = String(text ?? '').trim();
    if (!raw) return { kind: 'empty' };

    if (raw[0] === '=') {
        try {
            return { kind: 'calc', value: evalMath(raw.slice(1)) };
        } catch (e) {
            return { kind: 'calc', error: e.message };
        }
    }

    const kbAsk = /^(?:\?\?|ask)\s+(.+)$/i.exec(raw);
    if (kbAsk)
        return { kind: 'kb-ask', question: kbAsk[1].trim() };

    if (raw[0] === '/' || raw[0] === '?') {
        const q = raw.slice(1).trim();
        if (!q)
            return { kind: 'help', matches: searchCommands('', tabs) };
        const exact = matchQuickAction(q);
        if (exact)
            return { kind: 'action', ...exact };
        const matches = searchCommands(q, tabs);
        if (matches.length === 1)
            return matches[0].kind === 'tab' ? { kind: 'tab', id: matches[0].id } : matches[0];
        return { kind: 'search', query: q, matches };
    }

    const kbSync = /^kb-sync\s+(\S+)$/i.exec(raw);
    if (kbSync)
        return { kind: 'kb-sync-repo', repo: kbSync[1].trim() };
    const kbSearch = /^kb\?\s+(.+)$/i.exec(raw);
    if (kbSearch)
        return { kind: 'kb-search', query: kbSearch[1].trim() };
    const kbCap = /^kb\s+(.+)$/i.exec(raw);
    if (kbCap)
        return { kind: 'kb-capture', text: kbCap[1].trim() };

    if (/^[tn]$/i.test(raw)) return { kind: 'empty' };
    const prefixed = /^([tn])\s+(.+)$/i.exec(raw);
    if (prefixed) {
        let body = prefixed[2].trim();
        if (prefixed[1].toLowerCase() === 'n')
            return { kind: 'note', text: body };
        const starred = body.startsWith('!');
        if (starred) body = body.slice(1).trim();
        if (!body) return { kind: 'empty' };
        return { kind: 'task', text: body, starred };
    }

    const dur = /^(\d+)\s*(m|min|h|hr)?$/i.exec(raw);
    if (dur) {
        const unit = (dur[2] || 'm').toLowerCase();
        const minutes = parseInt(dur[1], 10) * (unit === 'h' || unit === 'hr' ? 60 : 1);
        if (minutes >= MIN_FOCUS && minutes <= MAX_FOCUS)
            return { kind: 'focus', minutes };
    }

    const exact = matchQuickAction(raw);
    if (exact)
        return { kind: 'action', ...exact };

    const tab = matchTab(raw, tabs);
    if (tab) return { kind: 'tab', id: tab };

    return { kind: 'task', text: raw, starred: false };
}
