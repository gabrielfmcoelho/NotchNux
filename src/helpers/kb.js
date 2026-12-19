// Local Obsidian Knowledge Base (dev-kb) helpers — pure, zero GNOME Shell imports.
// Tested directly under `gjs -m tests/kb-check.js`.

export const KB_VAULT_NAME = 'dev-kb';
export const KB_QMD_URL = 'http://127.0.0.1:8181';

export const KB_CHAT_STARTERS = [
    'Como e quando o dev-kb é populado?',
    'Quais armadilhas de Airflow e Trino existem?',
    'Qual padrão de cache Redis usamos na SEAD?',
];

export function markdownToPango(md) {
    let s = String(md ?? '').replace(/\r\n/g, '\n').trim();
    if (!s)
        return '';
    // Escape XML entities first so Pango markup never breaks
    s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // Inline `code` (preserve literal content without raw backticks)
    s = s.replace(/`([^`\n]+)`/g, '<tt><span background="#ffffff1a" foreground="#dbe5ff"> $1 </span></tt>');
    // **bold**
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    // Citation badges [1], [2]
    s = s.replace(/\[(\d{1,2})\]/g, '<span foreground="#8aa8ff"><b>[$1]</b></span>');
    // Clean markdown bullets & excessive blank lines
    s = s.replace(/^[ \t]*[-*]\s+/gm, '• ');
    s = s.replace(/\n{3,}/g, '\n\n');
    return s;
}

export function obsidianOpenUri(vault = KB_VAULT_NAME, file = '') {
    const v = encodeURIComponent(String(vault || KB_VAULT_NAME));
    const f = String(file ?? '').trim().replace(/^\/+/, '');
    if (!f)
        return `obsidian://open?vault=${v}`;
    return `obsidian://open?vault=${v}&file=${encodeURIComponent(f)}`;
}

export function obsidianGraphUri(vault = KB_VAULT_NAME, hasAdvancedUri = false) {
    const v = encodeURIComponent(String(vault || KB_VAULT_NAME));
    if (hasAdvancedUri)
        return `obsidian://advanced-uri?vault=${v}&commandid=${encodeURIComponent('graph:open')}`;
    return `obsidian://open?vault=${v}`;
}

export function slugifyKb(text) {
    const s = String(text ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 56);
    return s || 'quick-note';
}

export function formatQuickCaptureMarkdown(text, dateIso = '2026-01-01') {
    const body = String(text ?? '').trim();
    const title = body.split('\n')[0].slice(0, 80) || 'Quick capture';
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateIso)) ? String(dateIso) : '2026-01-01';
    return [
        '---',
        'type: concept',
        'scope: cross-repo',
        'repos: []',
        'status: draft',
        'verified: auto-draft',
        'distiller: notchnux-quick',
        'tags: [quick-capture]',
        `updated: ${safeDate}`,
        'sources: []',
        '---',
        '',
        `# ${title}`,
        '',
        body,
        '',
    ].join('\n');
}

export function parseLintCounts(lintMd) {
    const txt = String(lintMd ?? '');
    const grab = (re) => {
        const m = re.exec(txt);
        return m ? parseInt(m[1], 10) : 0;
    };
    return {
        total: grab(/Total de notas:\*\*\s*(\d+)/i),
        broken: grab(/Links quebrados:\*\*\s*(\d+)/i),
        orphans: grab(/Notas órfãs:\*\*\s*(\d+)/i),
        stale: grab(/desatualizadas \(stale\):\*\*\s*(\d+)/i),
        inbox: grab(/Rascunhos no inbox:\*\*\s*(\d+)/i),
    };
}

export function parseIndexCounts(indexMd) {
    const txt = String(indexMd ?? '');
    const sectionCount = (header) => {
        const re = new RegExp(`^##\\s+.*\\(\\x60?${header}/?\\x60?\\)\\s*\\((\\d+)\\)`, 'mi');
        const m = re.exec(txt);
        return m ? parseInt(m[1], 10) : 0;
    };
    return {
        guides: sectionCount('guides'),
        pitfalls: sectionCount('pitfalls'),
        decisions: sectionCount('decisions'),
        patterns: sectionCount('patterns'),
        concepts: sectionCount('concepts'),
        questions: sectionCount('questions'),
        repos: sectionCount('repos'),
        inbox: sectionCount('inbox'),
    };
}

export function searchKbIndex(indexMd, query, limit = 8) {
    const raw = String(query ?? '').trim().toLowerCase();
    const tokens = raw.split(/\s+/).filter(Boolean);
    const out = [];
    for (const line of String(indexMd ?? '').split('\n')) {
        if (!line.startsWith('- [['))
            continue;
        const m = /^- \[\[([^\]|]+)(?:\|([^\]]+))?\]\]\s*(?:\(`([^`]*)`\))?(.*)$/.exec(line);
        if (!m)
            continue;
        const stem = m[1].trim();
        const title = (m[2] || m[1]).trim();
        const meta = (m[3] || '').trim();
        const rest = (m[4] || '').trim();
        const summary = rest.includes('—') ? rest.split('—').slice(1).join('—').trim() : rest.replace(/`#[^`]+`/g, '').trim();
        const hay = `${stem} ${title} ${meta} ${rest}`.toLowerCase();
        if (tokens.length > 0 && !tokens.every(t => hay.includes(t)))
            continue;
        const score = tokens.length === 0 ? 1 : tokens.reduce((acc, t) => acc + (title.toLowerCase().includes(t) ? 3 : 1), 0);
        out.push({ stem, title, meta, summary, score });
    }
    out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return out.slice(0, Math.max(1, limit));
}

export function distillerStatusLabel(cooldownObj, nowSec = Math.floor(Date.now() / 1000)) {
    const cd = cooldownObj && typeof cooldownObj === 'object' ? cooldownObj : {};
    const claudeUntil = Number(cd.claude || 0);
    const agyUntil = Number(cd.agy || 0);
    if (claudeUntil <= nowSec)
        return { provider: 'claude', label: 'Claude · ready', ok: true };
    if (agyUntil <= nowSec)
        return { provider: 'agy', label: 'AGY · ready', ok: true };
    return { provider: 'fallback', label: 'Fallback', ok: false };
}

export function normalizeTask(t = {}) {
    const raw = t && typeof t === 'object' ? t : {};
    const rawSt = String(raw.status || 'active').toLowerCase();
    let status = 'active';
    if (['canceled', 'cancelled', 'paused'].includes(rawSt))
        status = 'canceled';
    else if (rawSt === 'error')
        status = 'error';
    else if (rawSt === 'done' || rawSt === 'concluded' || rawSt === 'completed')
        status = 'done';

    const rawPh = String(raw.phase || '').toLowerCase();
    let phase = rawPh;
    if (!phase) {
        if (status === 'active')
            phase = (Number(raw.edited_count || 0) > 0 || Number(raw.commit_count || 0) > 0 || (Array.isArray(raw.steps) && raw.steps.length > 0)) ? 'running' : 'planning';
        else if (status === 'done')
            phase = 'concluded';
        else
            phase = status;
    }

    const repos = [];
    const rt = raw.repos_touched;
    if (rt && typeof rt === 'object' && !Array.isArray(rt)) {
        for (const [name, br] of Object.entries(rt)) {
            if (name)
                repos.push({ name: String(name), branch: String(br || '') });
        }
        repos.sort((a, b) => a.name.localeCompare(b.name));
    }
    if (!repos.length && raw.repo) {
        repos.push({ name: String(raw.repo), branch: String(raw.branch || '') });
    }
    const repoLabel = repos.length
        ? repos.map(r => (r.branch ? `${r.name} (${r.branch})` : r.name)).join(', ')
        : String(raw.domain || 'workspace');

    const cleanLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const summary = cleanLine(raw.summary);
    const initialPrompt = cleanLine(raw.initial_prompt);
    const lastPrompt = cleanLine(raw.last_prompt);
    const title = summary || initialPrompt || lastPrompt || repoLabel;
    const focus = cleanLine(raw.focus);

    const steps = Array.isArray(raw.steps) ? raw.steps.filter(s => s && s.title) : [];
    const stepsTotal = Number(raw.steps_total ?? steps.length ?? 0);
    const stepsDone = Number(raw.steps_done ?? steps.filter(s => String(s.status || '').toLowerCase() === 'done').length ?? 0);
    const curStepObj = steps.find(s => String(s.status || '').toLowerCase() === 'in_progress')
        || [...steps].reverse().find(s => String(s.status || '').toLowerCase() === 'done');
    const currentStep = curStepObj ? cleanLine(curStepObj.title) : '';

    const hasPlan = Boolean(cleanLine(raw.plan_summary));
    const artifactsCount = Array.isArray(raw.artifacts) ? raw.artifacts.filter(Boolean).length : 0;
    const notesCount = Array.isArray(raw.notes_created) ? raw.notes_created.filter(Boolean).length : 0;
    const editedCount = Number(raw.edited_count || 0);
    const commitCount = Number(raw.commit_count || 0);
    const errorCount = Number(raw.error_count || 0);
    const isSubstantial = Boolean(
        editedCount >= 1 || commitCount >= 1 || status === 'error'
        || (errorCount >= 1 && cleanLine(raw.last_error))
        || artifactsCount >= 1
        || notesCount >= 1 || steps.length >= 1 || hasPlan || summary
    );

    let badge;
    if (status === 'active') {
        if (phase === 'planning')
            badge = { icon: '◎', label: 'Plan', tone: 'accent', active: true };
        else if (phase === 'running' || phase === 'executing')
            badge = { icon: '●', label: stepsTotal > 0 ? `Run ${stepsDone}/${stepsTotal}` : 'Run', tone: 'green', active: true };
        else
            badge = { icon: '●', label: 'Active', tone: 'green', active: true };
    } else if (status === 'canceled') {
        badge = { icon: '✕', label: 'Canceled', tone: 'orange', active: false };
    } else if (status === 'error') {
        badge = { icon: '!', label: 'Error', tone: 'red', active: false };
    } else {
        badge = { icon: '✓', label: 'Done', tone: 'muted', active: false };
    }

    return {
        ...raw,
        session_id: String(raw.session_id || ''),
        agent: String(raw.agent || '?'),
        status,
        phase,
        updated_at: String(raw.updated_at || ''),
        started_at: String(raw.started_at || ''),
        repos,
        repoLabel,
        summary,
        initialPrompt,
        title,
        focus,
        steps,
        stepsDone,
        stepsTotal,
        currentStep,
        hasPlan,
        artifactsCount,
        notesCount,
        editedCount,
        commitCount,
        errorCount,
        isSubstantial,
        badge,
    };
}

export function formatTaskBadge(t) {
    return normalizeTask(t).badge;
}

export function taskSignature(tasks = []) {
    if (!Array.isArray(tasks) || !tasks.length)
        return '';
    return tasks.slice(0, 15).map(t => {
        const n = t && t.badge ? t : normalizeTask(t);
        return [
            n.session_id, n.status, n.phase, n.updated_at, n.editedCount,
            n.commitCount, n.errorCount, n.stepsDone, n.stepsTotal,
            n.focus, n.summary, n.hasPlan ? 1 : 0, n.artifactsCount, n.notesCount, n.repoLabel,
        ].join('|');
    }).join(';;');
}

export function parseConfigEnv(raw) {
    const cfg = {};
    for (const ln of String(raw ?? '').split('\n')) {
        const line = ln.trim();
        if (!line || line.startsWith('#') || !line.includes('='))
            continue;
        const idx = line.indexOf('=');
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (k)
            cfg[k] = v;
    }
    return cfg;
}

export function repoHubPath(r) {
    if (!r || !r.name)
        return '_index';
    return r.domain ? `repos/${r.domain}/${r.name}` : `repos/${r.name}`;
}

export function parseInboxMeta(filename, content = '') {
    const fn = String(filename ?? '');
    const fallbackTitle = fn.replace(/\.md$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/-/g, ' ');
    const txt = String(content ?? '');
    let type = 'concept';
    let repo = '';
    let scope = '';
    let title = fallbackTitle;
    const fm = /^---\s*\n([\s\S]*?)\n---/.exec(txt);
    if (fm) {
        const rawFm = fm[1];
        const mType = /^type:\s*(\S+)/m.exec(rawFm);
        if (mType) type = mType[1].trim().replace(/^["']|["']$/g, '');
        const mScope = /^scope:\s*(\S+)/m.exec(rawFm);
        if (mScope) scope = mScope[1].trim().replace(/^["']|["']$/g, '');
        const mRepos = /^repos:\s*\[([^\]]*)\]/m.exec(rawFm);
        if (mRepos && mRepos[1].trim()) {
            repo = mRepos[1].split(',')[0].trim().replace(/^["']|["']$/g, '');
        } else {
            const mBlock = /^repos:\s*\n\s*-\s*(\S+)/m.exec(rawFm);
            if (mBlock) repo = mBlock[1].trim().replace(/^["']|["']$/g, '');
        }
        const body = txt.slice(fm[0].length);
        const mH1 = /^#\s+(.+)$/m.exec(body);
        if (mH1) title = mH1[1].trim();
    } else {
        const mH1 = /^#\s+(.+)$/m.exec(txt);
        if (mH1) title = mH1[1].trim();
    }
    return { file: fn, title: title || fallbackTitle, type, repo, scope };
}

const TRIVIAL_PROMPTS = new Set(['ok', 'okay', 'yes', 'no', 'sim', 'nao', 'não', 'look', 'go', 'continue', 'done', 'thanks', 'thx', 'hi', 'hey', 'oi', 'olá', 'ola', 'ping']);

export function filterVisibleTasks(tasksObjOrList, nowSec = Math.floor(Date.now() / 1000)) {
    const rawList = Array.isArray(tasksObjOrList)
        ? tasksObjOrList
        : Object.values(tasksObjOrList && typeof tasksObjOrList === 'object' ? tasksObjOrList : {});
    const stalePhantomCutoffSec = nowSec - 15 * 60;
    const isStaleActivePhantom = (t) => {
        if (t.status !== 'active' || t.isSubstantial)
            return false;
        const ms = Date.parse(t.updated_at || '');
        if (!Number.isFinite(ms))
            return false;
        return Math.floor(ms / 1000) < stalePhantomCutoffSec;
    };
    const isNoise = (t) => {
        if (t.is_noise)
            return true;
        if (t.isSubstantial)
            return false;
        const p = String(t.initialPrompt || t.last_prompt || '').trim().toLowerCase();
        if (!p)
            return false;
        if (TRIVIAL_PROMPTS.has(p))
            return true;
        return p.startsWith('call mcp tool ') || p.startsWith('sessão antigravity') || p.startsWith('sessao antigravity')
            || (p.length <= 4 && !p.includes(' '));
    };
    return rawList
        .filter(t => t && typeof t === 'object')
        .map(t => (t.badge ? t : normalizeTask(t)))
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .filter(t => (t.status === 'active' && !isStaleActivePhantom(t) && !isNoise(t)) || t.isSubstantial);
}

export function parseKbState({
    tasksObj = {},
    indexMd = '',
    inboxFiles = [],
    lintMd = '',
    openQuestionsCount = null,
    cooldownObj = {},
    qmdOk = false,
    qmdMemBytes = 0,
    hasAdvancedUri = false,
    nowSec = Math.floor(Date.now() / 1000),
} = {}) {
    const taskList = filterVisibleTasks(tasksObj, nowSec);
    const activeTasks = taskList.filter(t => t.status === 'active');
    const idxCounts = parseIndexCounts(indexMd);
    const lintCounts = parseLintCounts(lintMd);
    const inbox = [...(inboxFiles || [])]
        .filter(f => typeof f === 'string' && f.endsWith('.md'))
        .sort()
        .reverse();
    return {
        qmd: {
            ok: Boolean(qmdOk),
            memMb: qmdMemBytes > 0 ? Math.round(qmdMemBytes / (1024 * 1024)) : 0,
        },
        distiller: distillerStatusLabel(cooldownObj, nowSec),
        hasAdvancedUri: Boolean(hasAdvancedUri),
        counts: {
            activeTasks: activeTasks.length,
            inbox: inbox.length,
            openQuestions: openQuestionsCount !== null ? openQuestionsCount : idxCounts.questions,
            stale: lintCounts.stale,
        },
        tasks: taskList.slice(0, 15),
        inbox,
    };
}

export function parseQmdStatusCounts(text) {
    const raw = String(text ?? '');
    const grab = (re) => {
        const m = re.exec(raw);
        return m ? parseInt(m[1], 10) : 0;
    };
    return {
        total: grab(/Total:\s*(\d+)/i),
        vectors: grab(/Vectors:\s*(\d+)/i),
        pending: grab(/Pending:\s*(\d+)/i),
    };
}

export function parseAskResponse(rawStdout) {
    const raw = String(rawStdout ?? '').trim();
    if (!raw)
        return { answer: 'No response from kb-ask.', provider: 'error', sources: [], steps: [] };
    try {
        const s = raw.indexOf('{');
        const e = raw.lastIndexOf('}');
        const obj = JSON.parse(s !== -1 && e > s ? raw.slice(s, e + 1) : raw);
        return {
            answer: String(obj.answer || '').trim() || 'Empty answer.',
            provider: String(obj.provider || 'search-only'),
            sources: Array.isArray(obj.sources)
                ? obj.sources.filter(x => x && x.uri).slice(0, 5).map(x => ({
                    title: String(x.title || ''),
                    collection: String(x.collection || 'kb'),
                    uri: String(x.uri),
                    reason: String(x.reason || ''),
                }))
                : [],
            steps: Array.isArray(obj.steps) ? obj.steps.map(String).filter(Boolean).slice(0, 6) : [],
        };
    } catch (err) {
        return { answer: raw.slice(0, 280), provider: 'error', sources: [], steps: [] };
    }
}

export function extractRepoNames(indexMd) {
    const out = [];
    let inRepos = false;
    for (const line of String(indexMd ?? '').split('\n')) {
        if (/^##\s+/.test(line)) {
            inRepos = /\(`?repos\/?`?\)/i.test(line);
            continue;
        }
        if (!inRepos || !line.startsWith('- [['))
            continue;
        const m = /^- \[\[([^\]|]+)/.exec(line);
        if (m)
            out.push(m[1].trim());
    }
    return [...new Set(out)].sort();
}

const VALID_PROCESS_STEPS = ['openwiki', 'sync', 'analyze', 'extract', 'guide', 'embed', 'lint'];

export function buildProcessArgs(target, steps = ['sync', 'analyze', 'embed', 'lint'], maxLlmRepos = null) {
    const cleanTarget = String(target || '').trim() || 'all';
    const pickedSet = new Set(
        (Array.isArray(steps) ? steps : [])
            .map(s => String(s || '').trim().toLowerCase())
            .filter(s => VALID_PROCESS_STEPS.includes(s))
    );
    const ordered = VALID_PROCESS_STEPS.filter(s => pickedSet.has(s));
    const finalSteps = ordered.length ? ordered : ['sync', 'embed', 'lint'];
    const args = ['process', cleanTarget, '--steps', finalSteps.join(',')];
    if (maxLlmRepos !== null && maxLlmRepos !== undefined && Number.isFinite(Number(maxLlmRepos)) && Number(maxLlmRepos) >= 0) {
        args.push('--max-llm-repos', String(Math.floor(Number(maxLlmRepos))));
    }
    return args;
}

export function formatProcessButtonLabel(stepsObj = {}, batchLimit = 5, unanalyzedCount = 0, totalCount = 0) {
    const s = stepsObj && typeof stepsObj === 'object' ? stepsObj : {};
    const usesLlm = Boolean(s.openwiki || s.analyze || s.extract || s.guide);
    if (!usesLlm)
        return `Sync ${totalCount > 0 ? totalCount : 'All'}`;
    const lim = Number(batchLimit);
    const pool = unanalyzedCount > 0 ? unanalyzedCount : totalCount;
    if (lim === 0)
        return pool > 0 ? `Process All (${pool})` : 'Process All';
    const n = pool > 0 ? Math.min(lim, pool) : lim;
    return `Process ${n}`;
}

export function filterAndSortRepos(repos = [], filter = 'all', query = '') {
    const q = String(query || '').trim().toLowerCase();
    const flt = String(filter || 'all').toLowerCase();
    return (Array.isArray(repos) ? repos : [])
        .filter(r => r && r.name)
        .filter(r => {
            if (flt === 'unanalyzed' && r.has_analysis) return false;
            if (flt === 'analyzed' && !r.has_analysis) return false;
            if (q && !`${r.name} ${r.domain || ''} ${r.product || ''}`.toLowerCase().includes(q)) return false;
            return true;
        })
        .sort((a, b) => {
            const ua = a.has_analysis ? 1 : 0;
            const ub = b.has_analysis ? 1 : 0;
            if (ua !== ub) return ua - ub;
            const ma = Number(a.mtime || 0);
            const mb = Number(b.mtime || 0);
            if (ma !== mb) return mb - ma;
            return String(a.name).localeCompare(String(b.name));
        });
}

export function parseInsightsPayload(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
        try {
            obj = JSON.parse(raw || '{}');
        } catch (e) {
            obj = {};
        }
    }
    if (!obj || typeof obj !== 'object')
        obj = {};
    const c = obj.counts || {};
    const l = obj.lint || {};
    const q = obj.qmd || {};
    const col = q.collections || {};
    const g = obj.git || {};
    const p = obj.providers || {};
    return {
        total: Number(obj.total ?? q.total ?? 0),
        vectors: Number(obj.vectors ?? q.vectors ?? 0),
        pending: Number(obj.pending ?? q.pending ?? 0),
        qmd_ok: Boolean(obj.qmd_ok ?? q.ok ?? false),
        last_weekly: String(obj.last_weekly || ''),
        embed: obj.embed && typeof obj.embed === 'object' ? obj.embed : {},
        job: obj.job && typeof obj.job === 'object' ? obj.job : {},
        job_log_exists: Boolean(obj.job_log_exists || obj.embed_log_exists),
        embed_log_exists: Boolean(obj.embed_log_exists),
        counts: {
            total: Number(c.total || 0),
            guides: Number(c.guides || 0),
            pitfalls: Number(c.pitfalls || 0),
            decisions: Number(c.decisions || 0),
            patterns: Number(c.patterns || 0),
            concepts: Number(c.concepts || 0),
            questions: Number(c.questions || 0),
            repos: Number(c.repos || 0),
            inbox: Number(c.inbox || 0),
        },
        lint: {
            stale: Number(l.stale || 0),
            broken: Number(l.broken || 0),
            orphans: Number(l.orphans || 0),
            guides_issues: Number(l.guides_issues || 0),
            week: String(l.week || ''),
            updated: String(l.updated || ''),
        },
        collections: {
            kb: Number(col.kb || 0),
            skills: Number(col.skills || 0),
            repo_docs: Number(col.repo_docs || 0),
        },
        providers: {
            claude: { ready: Boolean(p.claude?.ready ?? true), cooldown_min: Number(p.claude?.cooldown_min || 0) },
            agy: { ready: Boolean(p.agy?.ready ?? true), cooldown_min: Number(p.agy?.cooldown_min || 0) },
        },
        git: {
            dirty: Number(g.dirty || 0),
            ahead: Number(g.ahead || 0),
            branch: String(g.branch || ''),
            last_commit: String(g.last_commit || ''),
        },
        repos: Array.isArray(obj.repos) ? obj.repos.filter(r => r && r.name) : [],
    };
}

export function formatProviderStatus(providers) {
    const p = providers || {};
    const fmtOne = (label, st) => {
        if (!st || st.ready)
            return `${label} ✓`;
        return st.cooldown_min > 0 ? `${label} cd ${st.cooldown_min}m` : `${label} cd`;
    };
    return `${fmtOne('Claude', p.claude)} · ${fmtOne('AGY', p.agy)}`;
}
