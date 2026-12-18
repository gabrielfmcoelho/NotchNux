// Run: gjs -m tests/maintenance-check.js  (exit 1 on the first failure)
// Tests parseFailedUnits, failedUnitsAlert, parseMaintScan, buildAdminCommands, and maint.sh scan.
import GLib from 'gi://GLib';
import {
    MAINT_ROUTINES, parseFailedUnits, failedUnitsAlert, parseMaintScan, buildAdminCommands,
} from '../src/helpers/maintenance.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

// ---- parseFailedUnits ----
{
    const sample = [
        'UNIT LOAD ACTIVE SUB DESCRIPTION',
        'swap.img.swap loaded failed failed /swap.img',
        'fwupd-refresh.service loaded failed failed Refresh fwupd metadata',
        '',
    ].join('\n');
    const u = parseFailedUnits(sample, 'system');
    eq(u.length, 2, 'skips header and blank lines');
    eq(u[0], { unit: 'swap.img.swap', scope: 'system', sub: 'failed', description: '/swap.img' }, 'first unit parsed');
    eq(parseFailedUnits('', 'user'), [], 'empty output gives empty list');
}

// ---- failedUnitsAlert ----
{
    eq(failedUnitsAlert([]), null, 'no failed units -> null');
    eq(failedUnitsAlert([{ unit: 'swap.img.swap' }]),
        { count: 1, title: 'Failed unit', value: 'swap.img.swap' }, 'single failed unit');
    eq(failedUnitsAlert([{ unit: 'swap.img.swap' }, { unit: 'foo.service' }]),
        { count: 2, title: 'Failed units', value: '2 (swap.img.swap, …)' }, 'multiple failed units');
}

// ---- parseMaintScan ----
{
    eq(parseMaintScan('not json'), null, 'invalid json returns null');
    const s = parseMaintScan(JSON.stringify({ stoppedContainers: 3, devSetupDir: '/tmp/ds', repoBehind: true }));
    eq([s.stoppedContainers, s.devSetupDir, s.repoBehind, s.failedSystem.length],
        [3, '/tmp/ds', true, 0], 'defaults filled cleanly');
}

// ---- buildAdminCommands ----
{
    ok(MAINT_ROUTINES.length === 6, '6 safe user routines defined');
    const base = buildAdminCommands({ journalSize: '1.2G', devSetupDir: '' });
    eq(base.map(c => c.id), ['journal-vacuum', 'snap-clean'], 'base admin commands without dev-setup');
    const full = buildAdminCommands({ journalSize: '1.2G', devSetupDir: '/tmp/ds' });
    ok(full.some(c => c.id === 'brave-policy') && full.some(c => c.id === 'nvidia-check') && full.some(c => c.id === 'swap-status'),
        'dev-setup scripts included when devSetupDir present');
}

// ---- maint.sh scan smoke test ----
{
    const [okSpawn, out, err, status] = GLib.spawn_command_line_sync('bash src/tools/maint.sh scan');
    ok(okSpawn && status === 0, `maint.sh scan exited cleanly (err=${new TextDecoder().decode(err)})`);
    const parsed = parseMaintScan(new TextDecoder().decode(out));
    ok(parsed !== null && Array.isArray(parsed.failedSystem) && Array.isArray(parsed.failedUser),
        'maint.sh scan returned valid normalized JSON');
}

print(`maintenance-check: ${n} checks passed`);
