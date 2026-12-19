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
    { id: 'process-all', aliases: ['kb-process-all'], action: 'kb-process-all', label: 'Process all repos (sync, embed, lint)' },
    { id: 'kb-insights', aliases: ['insights'], action: 'kb-sub', value: 'insights', label: 'Open KB Insights & Control Center' },
    { id: 'kb-repos', aliases: ['repos'], action: 'kb-sub', value: 'repos', label: 'Open KB Repos Passthrough' },
    { id: 'kb-push', aliases: ['push-kb'], action: 'kb-push', label: 'Commit & push dev-kb to GitHub' },
    { id: 'kb-reindex', aliases: ['reindex'], action: 'kb-reindex', label: 'Reindex dev-kb & mirror repo-docs' },
    { id: 'kb-sync-all', aliases: ['sync-kb'], action: 'kb-sync-all', label: 'Sync KB (reindex, lint & embed)' },
    { id: 'kb-consolidate-stale', aliases: ['stale', 'refresh-stale'], action: 'kb-consolidate-stale', label: 'Consolidate stale KB notes (agent review)' },
    { id: 'kb-consolidate-daily', aliases: ['daily-kb'], action: 'kb-consolidate-daily', label: 'Consolidate daily KB summary' },
    { id: 'kb-clean', aliases: ['kb-weekly', 'consolidate'], action: 'kb-consolidate', label: 'Run weekly KB consolidation & cleanup' },
    { id: 'guides', aliases: ['how-to', 'howto'], action: 'kb-guides', label: 'Open Guides & How-Tos catalog' },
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
    const kbProc = /^process\s+(\S+)$/i.exec(raw);
    if (kbProc)
        return { kind: 'kb-process', repo: kbProc[1].trim() };
    const kbLearn = /^(?:learn|study)\s+(.+)$/i.exec(raw);
    if (kbLearn) {
        let rest = kbLearn[1].trim();
        const academic = /(?:^|\s)--academic(?=\s|$)/i.test(rest);
        const deep = /(?:^|\s)--deep(?=\s|$)/i.test(rest);
        const topic = rest.replace(/(?:^|\s)--(?:academic|deep)(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim();
        if (topic)
            return { kind: 'kb-learn', topic, academic, depth: deep ? 'deep' : 'quick' };
        return { kind: 'empty' };
    }
    const kbGuide = /^guide\s+(.+)$/i.exec(raw);
    if (kbGuide)
        return { kind: 'kb-guide', topic: kbGuide[1].trim() };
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

function fuzzySubsequence(needle, haystack) {
    let i = 0;
    for (let j = 0; j < haystack.length && i < needle.length; j++) {
        if (haystack[j] === needle[i])
            i++;
    }
    return i === needle.length;
}

function scoreMatch(q, id, aliases, label) {
    const idL = String(id || '').toLowerCase();
    const lblL = String(label || '').toLowerCase();
    const alL = (aliases || []).map(a => String(a).toLowerCase());
    if (idL === q || alL.includes(q)) return 100;
    if (idL.startsWith(q) || alL.some(a => a.startsWith(q))) return 60;
    if (idL.includes(q) || alL.some(a => a.includes(q))) return 35;
    if (lblL.includes(q)) return 20;
    if (q.length >= 2 && (fuzzySubsequence(q, idL) || fuzzySubsequence(q, lblL))) return 10;
    return 0;
}

const DEFAULT_ZERO_IDS = ['kb-embed', 'graph', 'kb', 'agy', 'tokens', 'maint'];

// Grouped, ranked suggestions for the dedicated Command Sheet.
// Empty input immediately shows curated Quick Actions + Jump To tabs (no "/" required).
export function suggestCommands(rawText, tabs = []) {
    const raw = String(rawText ?? '').trim();
    const safeTabs = (tabs || []).filter(t => t && t.id !== 'command' && t.id !== 'launcher');

    if (!raw) {
        const items = [
            { kind: 'template', group: 'Quick Actions', key: '??', label: 'Ask dev-kb (agentic)', desc: 'Claude / AGY + QMD', prefill: '?? ' },
            { kind: 'template', group: 'Quick Actions', key: 'kb?', label: 'Search dev-kb index', desc: 'Instant filter + Enter deep', prefill: 'kb? ' },
        ];
        for (const id of DEFAULT_ZERO_IDS) {
            const a = QUICK_ACTIONS.find(x => x.id === id);
            if (a)
                items.push({ kind: 'action', group: 'Quick Actions', key: a.id, desc: a.aliases?.[0] || '', ...a });
        }
        for (const t of safeTabs.slice(0, 5)) {
            items.push({ kind: 'tab', group: 'Jump To', key: String(t.id), id: String(t.id), label: String(t.label ?? t.id), desc: 'Open tab' });
        }
        return items;
    }

    // Special live prefixes / expressions
    const isSpecial = raw[0] === '='
        || /^(?:\?\?|ask)\s+/i.test(raw)
        || /^kb\?\s+/i.test(raw)
        || /^kb\s+/i.test(raw)
        || /^kb-sync\s+/i.test(raw)
        || /^process\s+/i.test(raw)
        || /^(?:learn|study)\s+/i.test(raw)
        || /^guide\s+/i.test(raw)
        || /^[tn]\s+/i.test(raw)
        || /^\d+\s*(m|min|h|hr)?$/i.test(raw);
    if (isSpecial) {
        const cmd = parseCommand(raw, safeTabs);
        if (cmd.kind === 'calc')
            return [{ kind: 'preview', group: 'Command', key: '=', label: cmd.error ? cmd.error : `= ${cmd.value}`, desc: cmd.error ? 'Calculator' : 'Enter copies result', cmd }];
        if (cmd.kind === 'kb-ask')
            return [{ kind: 'preview', group: 'Knowledge Base', key: '??', label: `Ask dev-kb: ${cmd.question}`, desc: 'Agentic read-only search', cmd }];
        if (cmd.kind === 'kb-search')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'kb?', label: `Search dev-kb: ${cmd.query}`, desc: 'Instant + agentic Enter', cmd }];
        if (cmd.kind === 'kb-capture')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'kb', label: `Save to inbox: ${cmd.text}`, desc: 'Quick capture markdown', cmd }];
        if (cmd.kind === 'kb-sync-repo')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'kb-sync', label: `Sync repo docs: ${cmd.repo}`, desc: 'Refresh QMD collection', cmd }];
        if (cmd.kind === 'kb-process')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'process', label: `Process repo: ${cmd.repo}`, desc: 'Run full KB passthrough', cmd }];
        if (cmd.kind === 'kb-learn')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'learn', label: `Research & document: ${cmd.topic}`, desc: `Web + vault cross-check → inbox/${cmd.academic ? ' (academic)' : ''}`, cmd }];
        if (cmd.kind === 'kb-guide')
            return [{ kind: 'preview', group: 'Knowledge Base', key: 'guide', label: `Generate guide: ${cmd.topic}`, desc: 'Draft How-To in inbox/', cmd }];
        if (cmd.kind === 'focus')
            return [{ kind: 'preview', group: 'Focus', key: `${cmd.minutes}m`, label: `Start ${cmd.minutes} min focus`, desc: 'Timer session', cmd }];
        if (cmd.kind === 'note')
            return [{ kind: 'preview', group: 'Create', key: 'n', label: `Add note: ${cmd.text}`, desc: 'Save to Notes', cmd }];
        if (cmd.kind === 'task')
            return [{ kind: 'preview', group: 'Create', key: cmd.starred ? 't!' : 't', label: `Add task: ${cmd.text}`, desc: cmd.starred ? 'Starred task' : 'Save to Tasks', cmd }];
    }

    const explicitPrefix = raw[0] === '/' || raw[0] === '?';
    const q = (explicitPrefix ? raw.slice(1) : raw).trim().toLowerCase();
    if (!q)
        return suggestCommands('', safeTabs);

    const scored = [];
    for (const a of QUICK_ACTIONS) {
        const s = scoreMatch(q, a.id, a.aliases, a.label);
        if (s > 0)
            scored.push({ s, item: { kind: 'action', group: 'Quick Actions', key: a.id, desc: a.aliases?.[0] || '', ...a } });
    }
    for (const t of safeTabs) {
        const s = scoreMatch(q, t.id, [], t.label);
        if (s > 0)
            scored.push({ s, item: { kind: 'tab', group: 'Jump To', key: String(t.id), id: String(t.id), label: String(t.label ?? t.id), desc: 'Open tab' } });
    }
    scored.sort((a, b) => b.s - a.s || a.item.label.localeCompare(b.item.label));
    const matches = scored.slice(0, 7).map(x => x.item);

    const hasExact = scored.length > 0 && scored[0].s >= 100;
    if (!explicitPrefix && !hasExact) {
        matches.push({
            kind: 'preview',
            group: 'Create',
            key: 't',
            label: `Create task "${raw}"`,
            desc: 'Add to Tasks',
            cmd: { kind: 'task', text: raw, starred: false },
        });
    }
    return matches;
}
