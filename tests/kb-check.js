// Run: gjs -m tests/kb-check.js  (exit 1 on the first failure)
import {
    KB_VAULT_NAME, obsidianOpenUri, obsidianGraphUri,
    slugifyKb, formatQuickCaptureMarkdown, parseLintCounts,
    parseIndexCounts, searchKbIndex, distillerStatusLabel, parseKbState,
    parseQmdStatusCounts, parseAskResponse, extractRepoNames,
    buildProcessArgs, parseInsightsPayload, formatProviderStatus,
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

eq(slugifyKb('Atenção: Erro 401 no Gestor!'), 'atencao-erro-401-no-gestor', 'slugify diacritics');
const md = formatQuickCaptureMarkdown('Testar fallback do agy CLI', '2026-12-18');
ok(md.includes('distiller: notchnux-quick') && md.includes('updated: 2026-12-18') && md.includes('# Testar fallback do agy CLI'), 'quick capture frontmatter');

const lintSample = `
- **Total de notas:** 46
- **Links quebrados:** 0
- **Notas órfãs:** 1
- **Notas possivelmente desatualizadas (stale):** 3
- **Rascunhos no inbox:** 2
`;
eq(parseLintCounts(lintSample), { total: 46, broken: 0, orphans: 1, stale: 3, inbox: 2 }, 'parseLintCounts');

const idxSample = `
## Armadilhas Conhecidas (\`pitfalls/\`) (1)
- [[kc-clock-drift|Clock drift Keycloak]] (\`sead/reviewed\`) \`#keycloak\` — iat in the future
## Questões Abertas (\`questions/\`) (1)
- [[q-swap|Enable zram?]] (\`cross-repo/auto-draft\`) — check 12 GiB RAM
`;
const hits = searchKbIndex(idxSample, 'keycloak drift');
eq(hits.length, 1, 'searchKbIndex hits');
eq(hits[0].stem, 'kc-clock-drift', 'searchKbIndex stem');
eq(searchKbIndex(idxSample, 'zzzz').length, 0, 'searchKbIndex no hit');

eq(distillerStatusLabel({ claude: 100 }, 200).provider, 'claude', 'distiller claude ready');
eq(distillerStatusLabel({ claude: 500, agy: 100 }, 200).provider, 'agy', 'distiller agy failover');
eq(distillerStatusLabel({ claude: 500, agy: 600 }, 200).provider, 'fallback', 'distiller fallback');

const st = parseKbState({
    tasksObj: {
        a: { status: 'active', repo: 'gestor-v2', updated_at: '2026-12-18T12:00:00' },
        b: { status: 'done', repo: 'Bridge', updated_at: '2026-12-18T11:00:00' },
    },
    indexMd: idxSample,
    inboxFiles: ['2026-12-18-foo.md', 'ignore.txt'],
    lintMd: lintSample,
    cooldownObj: { claude: 500, agy: 100 },
    qmdOk: true,
    qmdMemBytes: 42 * 1024 * 1024,
    hasAdvancedUri: true,
    nowSec: 200,
});
eq(st.counts, { activeTasks: 1, inbox: 1, openQuestions: 1, stale: 3 }, 'parseKbState counts');
eq(st.qmd, { ok: true, memMb: 42 }, 'parseKbState qmd');
eq(st.distiller.provider, 'agy', 'parseKbState distiller');
eq(st.hasAdvancedUri, true, 'parseKbState advanced uri');

eq(parseQmdStatusCounts('Total: 1226 files indexed\nVectors: 372 embedded\nPending: 1112 need embedding'),
    { total: 1226, vectors: 372, pending: 1112 }, 'parseQmdStatusCounts');
const askOk = parseAskResponse('{"answer":"Use kb-lint.","provider":"agy-agentic","sources":[{"title":"Workflows","collection":"kb","uri":"obsidian://open?vault=dev-kb&file=concepts/dev-kb-workflows","reason":"Documents kb-lint"}],"steps":["Read concepts/dev-kb-workflows.md"]}');
eq(askOk.provider, 'agy-agentic', 'parseAskResponse provider');
eq(askOk.sources.length, 1, 'parseAskResponse sources');
eq(askOk.sources[0].reason, 'Documents kb-lint', 'parseAskResponse source reason');
eq(askOk.steps, ['Read concepts/dev-kb-workflows.md'], 'parseAskResponse steps');
eq(parseAskResponse('').provider, 'error', 'parseAskResponse empty');
eq(parseAskResponse('').steps, [], 'parseAskResponse empty steps');
eq(extractRepoNames('## Repositórios (`repos/`) (2)\n- [[gestor-v2|gestor-v2]]\n- [[Bridge|Bridge]]\n## Inbox (`inbox/`) (1)\n- [[draft]]'),
    ['Bridge', 'gestor-v2'], 'extractRepoNames');
eq(parseIndexCounts('## Guias & How-Tos (`guides/`) (4)\n## Armadilhas Conhecidas (`pitfalls/`) (1)').guides,
    4, 'parseIndexCounts guides');
eq(buildProcessArgs('NotchNux', ['sync', 'bogus', 'analyze']), ['process', 'NotchNux', '--steps', 'sync,analyze'], 'buildProcessArgs filters invalid');
eq(buildProcessArgs('', []), ['process', 'all', '--steps', 'sync,embed,lint'], 'buildProcessArgs defaults');
const ins = parseInsightsPayload('{"counts":{"guides":4},"lint":{"broken":0},"qmd":{"ok":true,"vectors":99,"collections":{"kb":10}},"providers":{"claude":{"ready":false,"cooldown_min":12},"agy":{"ready":true,"cooldown_min":0}}}');
eq(ins.counts.guides, 4, 'parseInsightsPayload counts');
eq(ins.collections.kb, 10, 'parseInsightsPayload collections');
eq(formatProviderStatus(ins.providers), 'Claude cd 12m · AGY ✓', 'formatProviderStatus');

print(`kb-check: ${n} checks passed`);
