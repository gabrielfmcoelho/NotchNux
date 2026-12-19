// Run: gjs -m tests/tokens-check.js  (exit 1 on the first failure)
// Tests parseClaudeJsonl, parseAntigravityJsonl, aggregateTokens, fmtTokens, shortModelName, and token-stats.py.
import GLib from 'gi://GLib';
import {
    parseClaudeJsonl, parseAntigravityJsonl, aggregateTokens, fmtTokens, shortModelName, parseTokenReport, parseAgyUsageReport,
} from '../src/helpers/tokens.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

// ---- parseClaudeJsonl with dedup ----
{
    const lines = [
        JSON.stringify({ timestamp: '2026-12-18T10:00:00Z', requestId: 'r1', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0, output_tokens: 5 } } }),
        // Streaming update for same requestId keeps larger output_tokens
        JSON.stringify({ timestamp: '2026-12-18T10:00:01Z', requestId: 'r1', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0, output_tokens: 20 } } }),
        JSON.stringify({ timestamp: '2026-12-15T10:00:00Z', requestId: 'r2', message: { model: 'claude-sonnet-4-6', usage: { input_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 100, output_tokens: 30 } } }),
        'not json',
    ].join('\n');
    const recs = parseClaudeJsonl(lines);
    eq(recs.length, 2, 'deduplicates by requestId');
    eq(recs[0].output, 20, 'keeps max output_tokens');
    const agg = aggregateTokens(recs, '2026-12-18', '2026-12-12');
    eq([agg.today.input, agg.today.cacheRead, agg.today.output, agg.today.turns, agg.today.cacheHitPct],
        [10, 90, 20, 1, 90], 'today bucket and cache hit %');
    eq([agg.week.turns, agg.week.total], [2, 300], 'week bucket aggregates both');
}

// ---- parseAntigravityJsonl ----
{
    const lines = [
        JSON.stringify({ type: 'USER_INPUT', content: 'hi' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', created_at: '2026-12-18T20:00:00Z', input_tokens: 1000, cache_read_tokens: 3000, output_tokens: 500 }),
    ].join('\n');
    const recs = parseAntigravityJsonl(lines);
    eq(recs.length, 1, 'ignores lines without token fields');
    eq(recs[0], { date: '2026-12-18', model: 'gemini-4-neon-high', input: 1000, cacheRead: 3000, cacheWrite: 0, output: 500 },
        'antigravity record parsed');
    const agg = aggregateTokens(recs, '2026-12-18', '2026-12-12');
    eq([agg.today.total, agg.today.cacheHitPct], [4500, 75], 'antigravity total & cacheHitPct');
}

// ---- formatters ----
eq([fmtTokens(0), fmtTokens(842), fmtTokens(1250), fmtTokens(12400), fmtTokens(1850000), fmtTokens(12300000)],
    ['0', '842', '1.3k', '12k', '1.9M', '12M'], 'fmtTokens formatting');
eq([shortModelName('claude-opus-5-5'), shortModelName('claude-sonnet-4-6-20250929'), shortModelName('gemini-4-neon-high'), shortModelName('custom-x')],
    ['Opus 5.5', 'Sonnet 4.6', 'Gemini Neon (High)', 'custom-x'], 'shortModelName');

// ---- token-stats.py smoke test ----
{
    const [okSpawn, out, err, status] = GLib.spawn_command_line_sync('python3 src/tools/token-stats.py');
    ok(okSpawn && status === 0, `token-stats.py exited cleanly (err=${new TextDecoder().decode(err)})`);
    const report = parseTokenReport(new TextDecoder().decode(out));
    ok(report !== null && report.today.length === 10, 'token-stats.py returned valid report');
    ok(report.combined.week.total === report.claude.week.total + report.antigravity.week.total,
        'combined week total equals claude + antigravity');
}

// ---- parseAgyUsageReport ----
{
    const sample = JSON.stringify({
        status: 'SUCCESS',
        response: 'Gemini Models\tWeekly Limit Remaining\t53%\t2026-12-25T15:38:26Z\nGemini Models\tFive Hour Limit Remaining\t40%\t2026-12-19T06:38:26Z\n',
        command: {
            name: 'usage',
            data: {
                groups: [
                    {
                        name: 'Gemini Models',
                        buckets: [
                            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.5337, reset_time: '2026-12-25T15:38:26Z' },
                            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.3980, reset_time: '2026-12-19T06:38:26Z' },
                        ],
                    },
                    {
                        name: 'Claude and GPT models',
                        buckets: [
                            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 },
                            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
                        ],
                    },
                ],
            },
        },
    });
    const q = parseAgyUsageReport(sample);
    ok(q !== null && q.groups.length === 2, 'parseAgyUsageReport groups length');
    eq([q.fiveHour.usedPct, q.fiveHour.remainingPct], [60, 40], 'gemini 5h used/remaining');
    eq([q.weekly.usedPct, q.weekly.remainingPct], [47, 53], 'gemini weekly used/remaining');
    ok(Number.isFinite(q.fiveHour.resetMs) && q.fiveHour.resetMs > 0, 'gemini 5h resetMs parsed');
    eq([q.groups[1].shortName, q.groups[1].fiveHour.usedPct, q.groups[1].weekly.usedPct], ['Claude/GPT', 0, 0], '3p group untouched');

    // TSV fallback
    const tsv = parseAgyUsageReport(JSON.stringify({
        status: 'SUCCESS',
        response: 'Gemini Models\tWeekly Limit Remaining\t53%\t2026-12-25T15:38:26Z\nGemini Models\tFive Hour Limit Remaining\t40%\t2026-12-19T06:38:26Z\n',
    }));
    ok(tsv !== null && tsv.fiveHour.usedPct === 60 && tsv.weekly.usedPct === 47, 'parseAgyUsageReport TSV fallback');

    // Invalid / error cases
    eq(parseAgyUsageReport(''), null, 'parseAgyUsageReport empty');
    eq(parseAgyUsageReport('{"status":"ERROR"}'), null, 'parseAgyUsageReport error status');
    eq(parseAgyUsageReport('not json'), null, 'parseAgyUsageReport invalid json');
}

print(`tokens-check: ${n} checks passed`);
