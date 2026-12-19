// Run: gjs -m tests/commands-check.js  (exit 1 on the first failure)
// Pure command-bar parser in helpers/commands.js. Read-only: never saves.
import { parseCommand, evalMath, searchCommands, suggestCommands } from '../src/helpers/commands.js';
import { TAB_DEFS } from '../src/helpers/config.js';
import { clampFocusMinutes } from '../src/helpers/productivity.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const throws = fn => { try { fn(); return false; } catch (e) { return true; } };
const TABS = TAB_DEFS.map(({ id, label }) => ({ id, label }));

eq(parseCommand('t buy milk', TABS), { kind: 'task', text: 'buy milk', starred: false }, 'task prefix');
eq(parseCommand('t !call bank', TABS), { kind: 'task', text: 'call bank', starred: true }, 'starred task');
eq(parseCommand('n idea', TABS), { kind: 'note', text: 'idea' }, 'note prefix');
eq(['25', '25m', '25 min', '1h'].map(s => parseCommand(s, TABS).minutes), [25, 25, 25, 60], 'focus durations');
eq(parseCommand('=2*(3+4)^2', TABS), { kind: 'calc', value: 98 }, 'math precedence');
eq(parseCommand('=2+', TABS), { kind: 'calc', error: 'Incomplete expression' }, 'bad math');
eq(parseCommand('wea', TABS), { kind: 'tab', id: 'weather' }, 'tab label prefix');
eq(parseCommand('abc', TABS), { kind: 'task', text: 'abc', starred: false }, 'fallback is a task');
eq(parseCommand('   ', TABS), { kind: 'empty' }, 'blank');
ok(throws(() => evalMath('process.exit()')), 'no code execution');

eq([clampFocusMinutes(0), clampFocusMinutes(500), clampFocusMinutes('x')], [1, 180, 25], 'clampFocusMinutes');
eq([parseCommand('mus', TABS).id, parseCommand('tray', TABS).id, parseCommand('tbuy', TABS).kind, parseCommand('t', TABS).kind,
    parseCommand('500', TABS).kind, parseCommand('0', TABS).kind, parseCommand('1 hr', TABS).minutes, parseCommand('25min', TABS).minutes],
['media', 'system', 'task', 'empty', 'task', 'task', 60, 25], 'edge cases');
eq([evalMath('-2^2'), evalMath('2^3^2'), evalMath('7%4'), evalMath(' .5 + 1.5 '), throws(() => evalMath('1/0')), throws(() => evalMath('2+a'))],
    [-4, 512, 3, 2, true, true], 'evalMath details');

// ---- quick commands & search ----
eq(parseCommand('bal', TABS).action, 'power', 'bare bal action');
eq(parseCommand('bal', TABS).value, 'balanced', 'bare bal value');
eq(parseCommand('/perf', TABS).value, 'performance', 'slash perf action');
eq(parseCommand('/prune', TABS).value, 'docker-prune-containers', 'slash prune action');
eq(parseCommand('reinstall', TABS).action, 'reinstall', 'reinstall keyword');
eq(parseCommand('maint', TABS).value, 'maint', 'maint keyword');
eq(parseCommand('tokens', TABS).value, 'tokens', 'tokens keyword');
eq([parseCommand('agy', TABS).action, parseCommand('agents', TABS).action], ['claude-view', 'claude-view'], 'agy and agents open Agents tab');
eq(parseCommand('ram', TABS).value, 'system', 'ram jumps to system');
eq(parseCommand('vpn', TABS).action, 'vpn-toggle', 'vpn toggle');
eq(parseCommand('/', TABS).kind, 'help', 'slash alone shows help');
eq(parseCommand('?', TABS).kind, 'help', 'question mark alone shows help');
ok(parseCommand('/pow', TABS).kind === 'search' && parseCommand('/pow', TABS).matches.length >= 2, 'slash search matches multiple power modes');
eq(parseCommand('/zzzznope', TABS), { kind: 'search', query: 'zzzznope', matches: [] }, 'unmatched slash search');
ok(searchCommands('tok', TABS).some(m => m.id === 'tokens'), 'searchCommands finds tokens');
ok(searchCommands('cal', TABS).some(m => m.kind === 'tab' && m.id === 'calendar'), 'searchCommands finds calendar tab');
eq(parseCommand('kb', TABS).value, 'kb', 'kb opens KB view');
eq(parseCommand('graph', TABS).action, 'kb-graph', 'graph opens Obsidian Graph View');
eq(parseCommand('lint', TABS).action, 'kb-lint', 'lint runs kb-lint');
eq(parseCommand('kb remember this pattern', TABS), { kind: 'kb-capture', text: 'remember this pattern' }, 'kb capture prefix');
eq(parseCommand('kb? keycloak drift', TABS), { kind: 'kb-search', query: 'keycloak drift' }, 'kb search prefix');
eq(parseCommand('?? como funciona o dev-kb?', TABS), { kind: 'kb-ask', question: 'como funciona o dev-kb?' }, '?? ask prefix');
eq(parseCommand('ask gestor jwe', TABS), { kind: 'kb-ask', question: 'gestor jwe' }, 'ask prefix');
eq(parseCommand('kb-sync gestor-v2', TABS), { kind: 'kb-sync-repo', repo: 'gestor-v2' }, 'kb-sync prefix');
eq(parseCommand('kb-embed', TABS).action, 'kb-embed', 'kb-embed action');
eq(parseCommand('kb-clean', TABS).action, 'kb-consolidate', 'kb-clean action');
eq(parseCommand('kb-sync-all', TABS).action, 'kb-sync-all', 'kb-sync-all action');
eq(parseCommand('kb-consolidate-stale', TABS).action, 'kb-consolidate-stale', 'kb-consolidate-stale action');
eq(parseCommand('kb-consolidate-daily', TABS).action, 'kb-consolidate-daily', 'kb-consolidate-daily action');
eq(parseCommand('guides', TABS).action, 'kb-guides', 'guides opens catalog');
eq(parseCommand('guide setup zram', TABS), { kind: 'kb-guide', topic: 'setup zram' }, 'guide prefix');
eq(parseCommand('learn SQLite WAL', TABS), { kind: 'kb-learn', topic: 'SQLite WAL', academic: false, depth: 'quick' }, 'learn prefix');
eq(parseCommand('learn --academic --deep attention sinks', TABS), { kind: 'kb-learn', topic: 'attention sinks', academic: true, depth: 'deep' }, 'learn flags');
eq(parseCommand('process NotchNux', TABS), { kind: 'kb-process', repo: 'NotchNux' }, 'process prefix');
eq(parseCommand('process-all', TABS).action, 'kb-process-all', 'process-all action');
eq(parseCommand('insights', TABS).action, 'kb-sub', 'insights sub action');
eq(parseCommand('kb-push', TABS).action, 'kb-push', 'kb-push action');
eq(parseCommand('kb-reindex', TABS).action, 'kb-reindex', 'kb-reindex action');

// ---- suggestCommands (dedicated zero-prefix Command Sheet) ----
const zero = suggestCommands('', TABS);
ok(zero.some(x => x.group === 'Quick Actions' && x.key === '??'), 'zero-state includes agentic Ask');
ok(zero.some(x => x.group === 'Jump To' && x.kind === 'tab'), 'zero-state includes Jump To tabs');
const emb = suggestCommands('emb', TABS);
ok(emb.length >= 1 && emb[0].id === 'kb-embed', 'partial word without slash ranks kb-embed first');
eq(suggestCommands('=2+3', TABS)[0].kind, 'preview', 'calc preview in suggestCommands');
const fb = suggestCommands('buy groceries', TABS);
ok(fb.length === 1 && fb[0].group === 'Create' && fb[0].cmd.kind === 'task', 'unmatched query offers explicit task fallback');
const lrn = suggestCommands('learn SQLite WAL', TABS);
ok(lrn.length === 1 && lrn[0].kind === 'preview' && lrn[0].cmd.kind === 'kb-learn', 'learn prefix previews kb-learn (never task)');
const std = suggestCommands('study attention sinks', TABS);
ok(std.length === 1 && std[0].kind === 'preview' && std[0].cmd.kind === 'kb-learn', 'study prefix previews kb-learn');

print(`commands-check: ${n} checks passed`);
