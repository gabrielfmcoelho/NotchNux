// Run: gjs -m tests/antigravity-check.js  (exit 1 on the first failure)
// Tests parseAntigravitySession, agyAlertFor, parseAgySessionsReport, and agy-sessions.py smoke test.
import GLib from 'gi://GLib';
import {
    parseAntigravitySession, agyAlertFor, parseAgySessionsReport, parseAgyConfigReport, describeAgyTool,
} from '../src/helpers/antigravity.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

const NOW = 1797630000000;

// ---- working state ----
{
    const tail = [
        'partial garbage line',
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '<USER_REQUEST>fix the bug</USER_REQUEST>' }),
        JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 1000, cache_read_tokens: 500, output_tokens: 200, tool_calls: [{ name: 'run_command' }] }),
    ].join('\n');
    const s = parseAntigravitySession('abc123456', tail, NOW - 10000, NOW);
    eq(s.state, 'working', 'planner with tool_calls is working');
    eq(s.activity, 'Running command', 'last tool mapped to friendly label');
    eq(s.name, 'fix the bug', 'name stripped of XML tags');
    eq(s.model, 'Gemini Neon (High)', 'model formatted');
    eq(s.tokens, 1700, 'tokens summed');
}

// ---- waiting state (ask_question) ----
{
    const tail = [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'start' }),
        JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question' }] }),
        JSON.stringify({ step_index: 3, type: 'GENERIC', status: 'DONE' }),
    ].join('\n');
    const s = parseAntigravitySession('xyz999', tail, NOW - 60000, NOW);
    eq(s.state, 'waiting', 'ask_question after last USER_INPUT is waiting');
    eq(s.activity, 'Waiting for your answer', 'waiting activity');
}

// ---- done / stale state ----
{
    const tail = JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE' });
    const s = parseAntigravitySession('done1', tail, NOW - 1000, NOW);
    eq(s.state, 'done', 'planner without tool_calls is done');
    const stale = parseAntigravitySession('stale1', JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'old' }), NOW - 10 * 60000, NOW);
    eq(stale.state, 'done', 'stale USER_INPUT falls back to done');
}

// ---- agyAlertFor ----
{
    eq(agyAlertFor(null, { name: 'a', state: 'waiting' }), null, 'first sight never alerts');
    eq(agyAlertFor({ state: 'working' }, { name: 'a', state: 'working' }), null, 'same state never alerts');
    eq(agyAlertFor({ state: 'working' }, { name: 'a', state: 'waiting' }),
        { state: 'waiting', title: 'a', value: 'needs your input' }, 'waiting alerts');
    eq(agyAlertFor({ state: 'working' }, { name: 'a', state: 'done' }),
        { state: 'done', title: 'a', value: 'finished' }, 'working -> done alerts');
    eq(agyAlertFor({ state: 'waiting' }, { name: 'a', state: 'done' }), null, 'waiting -> done does not alert');
}

eq(describeAgyTool('edit_file'), 'Editing a file', 'describeAgyTool');

// ---- agy-sessions.py smoke test ----
{
    const [okSpawn, out, err, status] = GLib.spawn_command_line_sync('python3 src/tools/agy-sessions.py');
    ok(okSpawn && status === 0, `agy-sessions.py exited cleanly (err=${new TextDecoder().decode(err)})`);
    const rows = parseAgySessionsReport(new TextDecoder().decode(out));
    ok(Array.isArray(rows), 'agy-sessions.py returned valid JSON array');
}

// ---- parseAgyConfigReport & agy-config.py smoke test ----
{
    eq(parseAgyConfigReport('not json'), null, 'invalid config json returns null');
    const c = parseAgyConfigReport(JSON.stringify({ mcp: [{ name: 'm', tools: 3 }], sharedSkills: true }));
    eq([c.mcp.length, c.plugins.length, c.rules.length, c.sharedSkills], [1, 0, 0, true], 'config defaults filled');

    const [okSpawn, out, err, status] = GLib.spawn_command_line_sync('python3 src/tools/agy-config.py');
    ok(okSpawn && status === 0, `agy-config.py exited cleanly (err=${new TextDecoder().decode(err)})`);
    const parsed = parseAgyConfigReport(new TextDecoder().decode(out));
    ok(parsed !== null && Array.isArray(parsed.mcp) && Array.isArray(parsed.plugins) && Array.isArray(parsed.rules),
        'agy-config.py returned valid mcp, plugins, rules arrays');
}

print(`antigravity-check: ${n} checks passed`);
