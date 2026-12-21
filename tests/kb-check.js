// Run: gjs -m tests/kb-check.js  (exit 1 on the first failure)
import GLib from 'gi://GLib';

import {
    KB_VAULT_NAME, KB_SCHEMA, obsidianOpenUri, obsidianGraphUri,
    searchKbNotes, distillerStatusLabel, parseKbState, resolveKbBin,
    parseAskResponse,
    buildProcessArgs, parseInsightsPayload, formatProviderStatus,
    normalizeTask, formatTaskBadge, taskSignature,
    formatProcessButtonLabel, filterAndSortRepos,
    repoHubPath, filterVisibleTasks,
    markdownToPango, KB_CHAT_STARTERS,
} from '../src/helpers/kb.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

eq(obsidianOpenUri(KB_VAULT_NAME, ''), 'obsidian://open?vault=dev-kb', 'open vault root');
eq(obsidianOpenUri(KB_VAULT_NAME, 'daily/2026-12-18'), 'obsidian://open?vault=dev-kb&file=daily%2F2026-12-18', 'open daily note');
eq(obsidianGraphUri(KB_VAULT_NAME, false), 'obsidian://open?vault=dev-kb', 'graph fallback uri');
eq(obsidianGraphUri(KB_VAULT_NAME, true), 'obsidian://advanced-uri?vault=dev-kb&commandid=graph%3Aopen', 'graph advanced uri');

// dev-kb contract (schema 1): everything the tab knows about the vault comes from `kb-maintain status --json`.
const statusSample = parseInsightsPayload(JSON.stringify({
    schema: 1,
    paths: { vault: '/v', cache: '/c', tasks_json: '/c/tasks.json', job_status_json: '/c/job-status.json', job_log: '/c/logs/job-latest.log' },
    inbox: [{ file: '2026-12-21-cookie.md', title: 'Cookie Secure em HTTP', type: 'pitfall', repo: 'front', scope: 'sead', updates: 'cookie-existing' }, 'garbage'],
    notes: [
        { folder: 'pitfalls', stem: 'kc-clock-drift', title: 'Clock drift Keycloak', meta: 'sead/reviewed', tags: ['keycloak'], summary: 'iat in the future' },
        { folder: 'questions', stem: 'q-swap', title: 'Enable zram?', meta: 'cross-repo/auto-draft', tags: [], summary: 'check 12 GiB RAM' },
        { title: 'no stem: dropped' },
    ],
    obsidian: { advanced_uri: true },
    counts: { inbox: 7, questions: 2 },
    lint: { stale: 3 },
    qmd_ok: true,
    providers: { claude: { ready: false, cooldown_min: 12 }, agy: { ready: true, cooldown_min: 0 } },
}));
eq(KB_SCHEMA, 1, 'supported contract version');
eq(statusSample.schema, 1, 'status schema');
eq(statusSample.paths.tasks_json, '/c/tasks.json', 'status paths');
eq(statusSample.inbox, [{ file: '2026-12-21-cookie.md', title: 'Cookie Secure em HTTP', type: 'pitfall', repo: 'front', scope: 'sead', updates: 'cookie-existing' }], 'status inbox entries are normalized and garbage dropped');
eq(statusSample.notes.length, 2, 'status notes without a stem are dropped');
eq(statusSample.advanced_uri, true, 'status obsidian plugin flag');
const emptyStatus = parseInsightsPayload('not json');
eq([emptyStatus.schema, emptyStatus.paths, emptyStatus.inbox, emptyStatus.notes, emptyStatus.advanced_uri], [0, {}, [], [], false], 'status defaults when dev-kb is absent or broken');

const hits = searchKbNotes(statusSample.notes, 'keycloak drift');
eq(hits.length, 1, 'searchKbNotes hits');
eq([hits[0].stem, hits[0].meta, hits[0].summary], ['kc-clock-drift', 'sead/reviewed', 'iat in the future'], 'searchKbNotes hit fields');
eq(searchKbNotes(statusSample.notes, 'zzzz').length, 0, 'searchKbNotes no hit');
eq(searchKbNotes(statusSample.notes, 'KEYCLOAK')[0].stem, 'kc-clock-drift', 'searchKbNotes matches tags, case-insensitive');

// Binaries: PATH first, then ~/.local/bin; null when dev-kb is not installed (the KB view is hidden).
eq(resolveKbBin('kb-maintain', () => '/usr/bin/kb-maintain', () => true, '/home/u'), '/usr/bin/kb-maintain', 'resolveKbBin prefers PATH');
eq(resolveKbBin('kb-maintain', () => null, p => p === '/home/u/.local/bin/kb-maintain', '/home/u'), '/home/u/.local/bin/kb-maintain', 'resolveKbBin falls back to ~/.local/bin');
eq(resolveKbBin('kb-maintain', () => null, () => false, '/home/u'), null, 'resolveKbBin null when absent');

eq(distillerStatusLabel({ claude: 100 }, 200).provider, 'claude', 'distiller claude ready');
eq(distillerStatusLabel({ claude: 500, agy: 100 }, 200).provider, 'agy', 'distiller agy failover');
eq(distillerStatusLabel({ claude: 500, agy: 600 }, 200).provider, 'fallback', 'distiller fallback');

const st = parseKbState({
    tasksObj: {
        a: { status: 'active', repo: 'gestor-v2', updated_at: '2026-12-18T12:00:00' },
        b: { status: 'done', repo: 'Bridge', updated_at: '2026-12-18T11:00:00' },
    },
    status: statusSample,
    nowSec: 200,
});
eq(st.counts, { activeTasks: 1, inbox: 7, openQuestions: 2, stale: 3 }, 'parseKbState counts come from status');
eq(st.qmd, { ok: true }, 'parseKbState qmd');
eq(st.distiller.provider, 'agy', 'parseKbState distiller (claude cooling down, agy ready)');
eq(st.hasAdvancedUri, true, 'parseKbState advanced uri');
eq(st.inbox.map(d => d.file), ['2026-12-21-cookie.md'], 'parseKbState inbox entries');
const stAbsent = parseKbState({ tasksObj: {}, status: null, nowSec: 200 });
eq([stAbsent.counts, stAbsent.inbox, stAbsent.qmd.ok], [{ activeTasks: 0, inbox: 0, openQuestions: 0, stale: 0 }, [], false], 'parseKbState renders empty when status is unavailable');

// A real tasks.json written by dev-kb (copied fixture, regenerate when the contract changes).
const fixtureDir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const [, fxBytes] = GLib.file_get_contents(`${fixtureDir}/fixtures/kb-tasks-v1.json`);
const fx = JSON.parse(new TextDecoder().decode(fxBytes));
const midNow = Math.floor(Date.parse(Object.values(fx.mid_run)[0].updated_at) / 1000);
const fxMid = parseKbState({ tasksObj: fx.mid_run, nowSec: midNow });
eq(fxMid.counts.activeTasks, 1, 'fixture: one active task mid-run');
eq(fxMid.tasks[0].badge.label, 'Run 1/4', 'fixture: step progress badge');
eq(fxMid.tasks[0].currentStep, 'Update NotchNux', 'fixture: current step');
ok(fxMid.tasks[0].repoLabel.includes('fake-repo (feat/test)') && fxMid.tasks[0].repoLabel.includes('NotchNux'), `fixture: touched repos label: ${fxMid.tasks[0].repoLabel}`);
eq([fxMid.tasks[0].artifactsCount, fxMid.tasks[0].commitCount], [1, 1], 'fixture: artifact and commit counts');
const fxFinal = parseKbState({ tasksObj: fx.final, nowSec: midNow + 3600 });
const fxById = Object.fromEntries(fxFinal.tasks.map(t => [t.session_id, t]));
eq(fxFinal.counts.activeTasks, 0, 'fixture: no active task at the end');
eq(fxById['sess-lifecycle-001'].badge.label, 'Done', 'fixture: done badge');
ok(fxById['sess-lifecycle-001'].title.startsWith('Completed Task Tracking v2'), 'fixture: done task shows the distilled summary');
eq([fxById['sess-cancel-002'].badge.label, fxById['sess-error-003'].badge.label], ['Canceled', 'Error'], 'fixture: canceled and error badges');
ok(!('sess-phantom-004' in fxById) && !('sess-stale-active-005' in fxById), 'fixture: phantom sessions are filtered out');
const askOk = parseAskResponse('{"answer":"Use kb-lint.","provider":"agy-agentic","sources":[{"title":"Workflows","collection":"kb","uri":"obsidian://open?vault=dev-kb&file=concepts/dev-kb-workflows","reason":"Documents kb-lint"}],"steps":["Read concepts/dev-kb-workflows.md"]}');
eq(askOk.provider, 'agy-agentic', 'parseAskResponse provider');
eq(askOk.sources.length, 1, 'parseAskResponse sources');
eq(askOk.sources[0].reason, 'Documents kb-lint', 'parseAskResponse source reason');
eq(askOk.steps, ['Read concepts/dev-kb-workflows.md'], 'parseAskResponse steps');
eq(parseAskResponse('').provider, 'error', 'parseAskResponse empty');
eq(parseAskResponse('').steps, [], 'parseAskResponse empty steps');
eq(buildProcessArgs('NotchNux', ['sync', 'bogus', 'analyze']), ['process', 'NotchNux', '--steps', 'sync,analyze'], 'buildProcessArgs filters invalid');
eq(buildProcessArgs('', []), ['process', 'all', '--steps', 'sync,embed,lint'], 'buildProcessArgs defaults');
const ins = parseInsightsPayload('{"counts":{"guides":4},"lint":{"broken":0},"qmd":{"ok":true,"vectors":99,"collections":{"kb":10}},"providers":{"claude":{"ready":false,"cooldown_min":12},"agy":{"ready":true,"cooldown_min":0}}}');
eq(ins.counts.guides, 4, 'parseInsightsPayload counts');
eq(ins.collections.kb, 10, 'parseInsightsPayload collections');
eq(formatProviderStatus(ins.providers), 'Claude cd 12m · AGY ✓', 'formatProviderStatus');

// Task Tracking v2 lifecycle normalization, badges, signatures & phantom filter
const tPlan = normalizeTask({
    session_id: 's-plan', agent: 'antigravity', status: 'active', phase: 'planning',
    repo: 'sead', initial_prompt: 'Design task tracking v2 architecture', updated_at: '2026-12-18T23:00:00',
});
eq(tPlan.badge, { icon: '◎', label: 'Plan', tone: 'accent', active: true }, 'plan badge');
eq(tPlan.title, 'Design task tracking v2 architecture', 'plan title uses initial_prompt');

const tRun = normalizeTask({
    session_id: 's-run', agent: 'antigravity', status: 'active', phase: 'running',
    repos_touched: { NotchNux: 'dev', 'dev-setup-profile': 'main' },
    initial_prompt: 'Implement task tracking v2', last_prompt: 'look',
    plan_summary: '# Plan — Upgrade kb-hook',
    steps: [
        { title: 'Upgrade kb-hook', status: 'done' },
        { title: 'Update NotchNux UI', status: 'in_progress' },
        { title: 'Run tests', status: 'pending' },
    ],
    steps_done: 1, steps_total: 3, edited_count: 4, commit_count: 1,
    artifacts: ['/tmp/plan.md'], notes_created: ['my-note'],
    updated_at: '2026-12-18T23:05:00',
});
eq(tRun.badge, { icon: '●', label: 'Run 1/3', tone: 'green', active: true }, 'mid-running badge');
eq(tRun.repoLabel, 'dev-setup-profile (main), NotchNux (dev)', 'repos_touched formatted');
eq(tRun.title, 'Implement task tracking v2', 'trivial last_prompt ignored');
eq(tRun.currentStep, 'Update NotchNux UI', 'currentStep tracks in_progress');
eq(tRun.hasPlan, true, 'hasPlan true');
eq(tRun.artifactsCount, 1, 'artifactsCount');
eq(tRun.notesCount, 1, 'notesCount');

const tDone = normalizeTask({
    session_id: 's-done', agent: 'claude-code', status: 'done', phase: 'concluded',
    summary: 'Implemented Task Tracking v2 across hooks and NotchNux',
    edited_count: 5, commit_count: 2, updated_at: '2026-12-18T23:10:00',
});
eq(formatTaskBadge(tDone), { icon: '✓', label: 'Done', tone: 'muted', active: false }, 'done badge');
eq(tDone.title, 'Implemented Task Tracking v2 across hooks and NotchNux', 'done prefers distilled summary');

const tCancel = normalizeTask({
    session_id: 's-cancel', agent: 'antigravity', status: 'canceled', phase: 'canceled',
    edited_count: 1, updated_at: '2026-12-18T23:12:00',
});
eq(formatTaskBadge(tCancel), { icon: '✕', label: 'Canceled', tone: 'orange', active: false }, 'canceled badge');

const tErr = normalizeTask({
    session_id: 's-err', agent: 'antigravity', status: 'error', phase: 'error',
    error_count: 2, edited_count: 1, updated_at: '2026-12-18T23:14:00',
});
eq(formatTaskBadge(tErr), { icon: '!', label: 'Error', tone: 'red', active: false }, 'error badge');

ok(taskSignature([tPlan]) !== taskSignature([tRun]), 'taskSignature changes across states');
const tRunProg = { ...tRun, stepsDone: 2, steps_done: 2 };
ok(taskSignature([tRun]) !== taskSignature([tRunProg]), 'taskSignature changes on step progress');

const stV2 = parseKbState({
    nowSec: Math.floor(Date.parse('2026-12-18T23:05:00') / 1000),
    tasksObj: {
        's-plan': { session_id: 's-plan', status: 'active', phase: 'planning', edited_count: 0, updated_at: '2026-12-18T23:00:00' },
        's-phantom': { session_id: 's-phantom', status: 'done', phase: 'concluded', edited_count: 0, commit_count: 0, updated_at: '2026-12-18T22:00:00' },
        's-done': { session_id: 's-done', status: 'done', phase: 'concluded', edited_count: 3, commit_count: 1, updated_at: '2026-12-18T22:30:00' },
    },
});
eq(stV2.counts.activeTasks, 1, 'parseKbState keeps active planning task');
eq(stV2.tasks.map(x => x.session_id), ['s-plan', 's-done'], 'parseKbState filters phantom done task');

const stExpire = parseKbState({
    nowSec: Math.floor(Date.parse('2026-12-18T23:30:00Z') / 1000),
    tasksObj: {
        's-orphaned': { session_id: 's-orphaned', status: 'active', phase: 'planning', edited_count: 0, updated_at: '2026-12-18T23:00:00Z' },
        's-fresh': { session_id: 's-fresh', status: 'active', phase: 'planning', edited_count: 0, updated_at: '2026-12-18T23:25:00Z' },
    },
});
eq(stExpire.counts.activeTasks, 1, 'parseKbState expires stale 0-activity active phantom');
eq(stExpire.tasks.map(x => x.session_id), ['s-fresh'], 'parseKbState keeps fresh active planning task');

// OpenWiki + Extract canonical ordering & --max-llm-repos
eq(buildProcessArgs('all', ['lint', 'extract', 'openwiki', 'sync'], 5),
    ['process', 'all', '--steps', 'openwiki,sync,extract,lint', '--max-llm-repos', '5'], 'buildProcessArgs openwiki+extract order + batch 5');
eq(buildProcessArgs('all', ['openwiki', 'analyze'], 0),
    ['process', 'all', '--steps', 'openwiki,analyze', '--max-llm-repos', '0'], 'buildProcessArgs batch 0 = all');

// Honest Process CTA labels
eq(formatProcessButtonLabel({ openwiki: true, sync: true }, 5, 29, 35), 'Process 5', 'CTA batch 5');
eq(formatProcessButtonLabel({ extract: true }, 5, 29, 35), 'Process 5', 'CTA extract counts as LLM');
eq(formatProcessButtonLabel({ analyze: true }, 15, 10, 35), 'Process 10', 'CTA caps at unanalyzed');
eq(formatProcessButtonLabel({ guide: true }, 0, 29, 35), 'Process All (29)', 'CTA batch 0 shows unanalyzed');
eq(formatProcessButtonLabel({ sync: true, embed: true, lint: true }, 5, 29, 35), 'Sync 35', 'CTA non-LLM says Sync 35');

// Repo filtering & unanalyzed-first mtime sorting
const sampleRepos = [
    { name: 'beta', domain: 'sead', product: 'p', has_analysis: true, mtime: 300 },
    { name: 'alpha', domain: 'inovadata', product: '', has_analysis: false, mtime: 100 },
    { name: 'gamma', domain: 'sead', product: 'q', has_analysis: false, mtime: 250 },
];
eq(filterAndSortRepos(sampleRepos, 'all', '').map(r => r.name), ['gamma', 'alpha', 'beta'], 'unanalyzed-first mtime sort');
eq(filterAndSortRepos(sampleRepos, 'unanalyzed', '').map(r => r.name), ['gamma', 'alpha'], 'filter unanalyzed');
eq(filterAndSortRepos(sampleRepos, 'analyzed', '').map(r => r.name), ['beta'], 'filter analyzed');
eq(filterAndSortRepos(sampleRepos, 'all', 'sead').map(r => r.name), ['gamma', 'beta'], 'filter query');

// repoHubPath (flat SEAD) and filterVisibleTasks
eq(repoHubPath({ name: 'gestor-v2', domain: 'sead', product: 'gestor' }), 'repos/sead/gestor-v2', 'repoHubPath flat SEAD layout');
eq(repoHubPath({ name: 'NotchNux', domain: 'tools', product: '' }), 'repos/tools/NotchNux', 'repoHubPath tools layout');
const fvt = filterVisibleTasks({
    't-empty': { session_id: 't-empty', status: 'active', phase: 'planning', updated_at: '2026-12-18T23:28:00Z' },
    't-trivial': { session_id: 't-trivial', status: 'active', phase: 'planning', initial_prompt: 'look', updated_at: '2026-12-18T23:29:00Z' },
    't-sub': { session_id: 't-sub', status: 'active', phase: 'planning', initial_prompt: 'Sessão antigravity', updated_at: '2026-12-18T23:29:00Z' },
    't-stale': { session_id: 't-stale', status: 'active', phase: 'planning', updated_at: '2026-12-18T22:00:00Z' },
}, Math.floor(Date.parse('2026-12-18T23:30:00Z') / 1000));
eq(fvt.map(t => t.session_id), ['t-empty'], 'filterVisibleTasks keeps fresh empty active and drops trivial/subagent/stale');

// markdownToPango & KB_CHAT_STARTERS
ok(KB_CHAT_STARTERS.length >= 3, 'has chat starter prompts');
const mp = markdownToPango('Use `dev-kb` com **cuidado** <tag> & veja [1].\n- item 1');
ok(!mp.includes('`') && mp.includes('<tt>'), 'markdownToPango formats inline code without raw backticks');
ok(mp.includes('<b>cuidado</b>'), 'markdownToPango formats bold');
ok(mp.includes('&lt;tag&gt;') && mp.includes('&amp;'), 'markdownToPango escapes XML entities');
ok(mp.includes('<b>[1]</b>'), 'markdownToPango highlights citations');
ok(mp.includes('• item 1'), 'markdownToPango converts markdown bullets');

print(`kb-check: ${n} checks passed`);
