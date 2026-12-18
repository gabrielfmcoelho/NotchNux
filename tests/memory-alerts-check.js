// Run: gjs -m tests/memory-alerts-check.js  (exit 1 on the first failure)
// Tests parseMeminfo, memoryAlertFor, AlertQueue memory alerts, and memoryAlerts config flag.
import GLib from 'gi://GLib';
import {
    AlertQueue, AlertHistory, ALERT_HISTORY_MAX, ALERT_MS, formatPeekBody, parseMeminfo, memoryAlertFor,
    MEM_HIGH_PCT, MEM_HIGH_RESET_PCT, MEM_CRIT_PCT, MEM_CRIT_RESET_PCT,
} from '../src/helpers/alerts.js';
import { ConfigStore, FEATURE_DEFS } from '../src/helpers/config.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

// ---- parseMeminfo ----
{
    const sample = [
        'MemTotal:       10000000 kB',
        'MemFree:         1000000 kB',
        'MemAvailable:    1500000 kB',
        'SwapTotal:       4000000 kB',
        'SwapFree:        3000000 kB',
    ].join('\n');
    const m = parseMeminfo(sample);
    eq([m.ram, m.swap, m.hasSwap, m.sampled], [85, 25, true, true], 'parseMeminfo normal sample');
    eq([m.memTotalKb, m.memAvailableKb, m.swapTotalKb, m.swapFreeKb],
        [10000000, 1500000, 4000000, 3000000], 'parseMeminfo raw kB values');

    const noSwap = [
        'MemTotal:       10000000 kB',
        'MemAvailable:     400000 kB',
        'SwapTotal:             0 kB',
        'SwapFree:              0 kB',
    ].join('\n');
    const m2 = parseMeminfo(noSwap);
    eq([m2.ram, m2.swap, m2.hasSwap, m2.sampled], [96, 0, false, true], 'parseMeminfo zero swap');

    const empty = parseMeminfo('');
    eq([empty.ram, empty.swap, empty.hasSwap, empty.sampled], [0, 0, false, false], 'parseMeminfo empty input');
}

// ---- memoryAlertFor hysteresis ----
{
    const snap = (ram, hasSwap = true, sampled = true) => ({ ram, hasSwap, sampled });

    // Unsampled input is ignored without mutating state
    let r = memoryAlertFor(null, snap(99, false, false));
    eq(r, { alert: null, state: null }, 'unsampled sample ignored');

    // First sample records baseline only (no alert on login, even if already high)
    r = memoryAlertFor(null, snap(88, true));
    eq(r, { alert: null, state: { high: true, critical: false } }, 'baseline at 88% suppresses initial high alert');

    // First sample below threshold
    r = memoryAlertFor(null, snap(40, true));
    eq(r, { alert: null, state: { high: false, critical: false } }, 'baseline at 40%');

    // Crossing high threshold triggers high alert once
    r = memoryAlertFor(r.state, snap(MEM_HIGH_PCT, false));
    eq(r.alert, { type: 'high', ram: MEM_HIGH_PCT, hasSwap: false }, 'crossing 85% triggers high alert with hasSwap=false');

    // Hovering near high threshold (above reset) does not repeat
    r = memoryAlertFor(r.state, snap(84, false));
    eq(r.alert, null, 'dipping to 84% stays latched');
    r = memoryAlertFor(r.state, snap(86, false));
    eq(r.alert, null, 'rising back to 86% does not re-alert');

    // Dropping to reset threshold clears high latch
    r = memoryAlertFor(r.state, snap(MEM_HIGH_RESET_PCT, true));
    eq(r.state.high, false, 'dropping to 75% resets high latch');
    r = memoryAlertFor(r.state, snap(86, true));
    eq(r.alert, { type: 'high', ram: 86, hasSwap: true }, 're-crossing 85% triggers high alert again');

    // Escalating to critical triggers critical alert even when high is already latched
    r = memoryAlertFor(r.state, snap(MEM_CRIT_PCT, false));
    eq(r.alert, { type: 'critical', ram: MEM_CRIT_PCT, hasSwap: false }, 'crossing 95% escalates to critical');

    // Hovering near critical threshold (above critical reset) does not repeat
    r = memoryAlertFor(r.state, snap(90, false));
    eq(r.alert, null, 'dipping to 90% stays critical-latched');
    r = memoryAlertFor(r.state, snap(96, false));
    eq(r.alert, null, 'rising back to 96% does not re-alert');

    // Dropping to critical reset (still above high reset) clears only critical latch
    r = memoryAlertFor(r.state, snap(MEM_CRIT_RESET_PCT, true));
    eq(r.state, { high: true, critical: false }, 'dropping to 88% clears critical latch only');
    r = memoryAlertFor(r.state, snap(95, true));
    eq(r.alert, { type: 'critical', ram: 95, hasSwap: true }, 're-crossing 95% triggers critical alert again');

    // Jumping directly from normal to critical alerts critical only
    r = memoryAlertFor({ high: false, critical: false }, snap(97, true));
    eq(r.alert, { type: 'critical', ram: 97, hasSwap: true }, 'direct jump to 97% alerts critical');
    eq(r.state, { high: true, critical: true }, 'direct jump latches both high and critical');
}

// ---- AlertQueue integration ----
{
    eq(ALERT_MS.memory, 5000, 'ALERT_MS.memory is 5000ms');
    const q = new AlertQueue();
    eq(q.enqueue({ kind: 'memory', title: 'High Memory', value: '85%' }), 'show', 'memory alert shows immediately');
    eq(AlertQueue.durationOf(q.current), 5000, 'memory alert default duration');
    eq(q.enqueue({ kind: 'memory', title: 'Critical Memory', value: '95%' }), 'replace', 'new memory alert replaces current');
    eq(q.current.value, '95%', 'replaced memory alert keeps latest value');
}

// ---- ConfigStore memoryAlerts flag ----
{
    const tmpCfg = GLib.dir_make_tmp('nnx-mem-cfg-XXXXXX');
    GLib.setenv('XDG_CONFIG_HOME', tmpCfg, true);
    const def = FEATURE_DEFS.find(f => f.id === 'memoryAlerts');
    ok(!!def, 'memoryAlerts exists in FEATURE_DEFS');
    eq(def.default, true, 'memoryAlerts defaults to true');

    const c = new ConfigStore({ readFile: p => { try { return GLib.file_get_contents(p)[1]; } catch (e) { return null; } } });
    eq(c.isFeatureEnabled('memoryAlerts'), true, 'memoryAlerts enabled by default');
    c.setFeatureEnabled('memoryAlerts', false);
    const again = new ConfigStore({ readFile: p => { try { return GLib.file_get_contents(p)[1]; } catch (e) { return null; } } });
    eq(again.isFeatureEnabled('memoryAlerts'), false, 'memoryAlerts toggle round-trips');
}

// ---- AlertHistory ----
{
    const h = new AlertHistory();
    ok(!h.record({ kind: 'level', title: 'Volume', value: '50%', instant: true }, 1000), 'instant alerts skipped');
    ok(h.record({ kind: 'vpn', title: 'Forti disconnected', value: 'Click to reconnect' }, 1000), 'records alert');
    ok(!h.record({ kind: 'vpn', title: 'Forti disconnected', value: 'Click to reconnect' }, 3000), 'deduplicates within 5s');
    ok(h.record({ kind: 'vpn', title: 'Forti disconnected', value: 'Click to reconnect' }, 7000), 'records again after 5s');
    eq(h.unreadCount, 2, 'unread count tracks new alerts');
    h.markAllRead();
    eq(h.unreadCount, 0, 'markAllRead clears unread count');
    for (let i = 0; i < 20; i++)
        h.record({ kind: 'k', title: `A${i}`, value: `${i}` }, 10000 + i * 10000);
    eq(h.items.length, ALERT_HISTORY_MAX, 'history capped at ALERT_HISTORY_MAX');
    eq(h.items[0].title, 'A19', 'newest item first');
    h.clear();
    eq(h.items.length, 0, 'clear empties history');
}

// ---- formatPeekBody ----
{
    const single = 'Build succeeded in 2.3s';
    eq(formatPeekBody(single), single, 'single-line notification unchanged');
    const twenty = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const clipped = formatPeekBody(twenty);
    eq(clipped, 'line 1\nline 2\nline 3\n(+17 more lines)', '20-line notification clipped to 3 lines with suffix');
    const fourSticky = 'a\nb\nc\nd';
    eq(formatPeekBody(fourSticky, { sticky: true }), fourSticky, '4-line sticky Claude command preserved');
    const eightSticky = Array.from({ length: 8 }, (_, i) => `cmd ${i + 1}`).join('\n');
    eq(formatPeekBody(eightSticky, { sticky: true }), 'cmd 1\ncmd 2\ncmd 3\ncmd 4\ncmd 5\ncmd 6…', '8-line sticky capped at 6 lines');
}

print(`ok (${n} checks)`);
