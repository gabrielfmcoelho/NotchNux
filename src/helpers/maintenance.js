// Maintenance & systemd health helpers — pure logic, zero GNOME Shell imports.
// Tested directly under `gjs -m tests/maintenance-check.js`.

export const MAINT_ROUTINES = [
    { id: 'docker-stop-loops', label: 'Stop restarting containers', desc: 'Disable auto-restart & stop looping containers', confirm: false },
    { id: 'docker-prune-containers', label: 'Prune stopped containers', desc: 'Remove all exited Docker containers', confirm: true },
    { id: 'docker-prune-images', label: 'Prune dangling images', desc: 'Remove unused untagged Docker images', confirm: true },
    { id: 'go-clean-cache', label: 'Clean Go caches', desc: 'Run go clean -testcache -cache', confirm: false },
    { id: 'uv-cache-prune', label: 'Prune uv cache', desc: 'Run uv cache prune', confirm: false },
    { id: 'npm-cache-clean', label: 'Clean npm cache', desc: 'Run npm cache clean --force', confirm: false },
];

// Parse `systemctl --failed --no-legend --no-pager --plain` output into
// [{ unit, scope, sub, description }].
export function parseFailedUnits(text, scope = 'system') {
    let out = [];
    for (let raw of String(text ?? '').split('\n')) {
        let line = raw.trim();
        if (!line || /^UNIT\s+/i.test(line))
            continue;
        let m = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
        if (!m)
            continue;
        out.push({ unit: m[1], scope, sub: m[4], description: m[5] || '' });
    }
    return out;
}

// Build a pill alert summary for failed systemd units, or null when healthy.
export function failedUnitsAlert(units) {
    let list = Array.isArray(units) ? units : [];
    if (!list.length)
        return null;
    if (list.length === 1)
        return { count: 1, title: 'Failed unit', value: list[0].unit };
    return { count: list.length, title: 'Failed units', value: `${list.length} (${list[0].unit}, …)` };
}

// Safely parse JSON emitted by `src/tools/maint.sh scan`.
export function parseMaintScan(text) {
    let d = {};
    try {
        let parsed = JSON.parse(String(text ?? ''));
        if (parsed && typeof parsed === 'object')
            d = parsed;
    } catch (e) {
        return null;
    }
    return {
        failedSystem: Array.isArray(d.failedSystem) ? d.failedSystem : [],
        failedUser: Array.isArray(d.failedUser) ? d.failedUser : [],
        stoppedContainers: Number.isFinite(d.stoppedContainers) ? d.stoppedContainers : 0,
        restartingContainers: Array.isArray(d.restartingContainers) ? d.restartingContainers : [],
        dockerReclaimable: typeof d.dockerReclaimable === 'string' ? d.dockerReclaimable : '',
        goCacheSize: typeof d.goCacheSize === 'string' ? d.goCacheSize : '',
        uvCacheSize: typeof d.uvCacheSize === 'string' ? d.uvCacheSize : '',
        npmCacheSize: typeof d.npmCacheSize === 'string' ? d.npmCacheSize : '',
        journalSize: typeof d.journalSize === 'string' ? d.journalSize : '',
        devSetupDir: typeof d.devSetupDir === 'string' ? d.devSetupDir : '',
        installedCommit: typeof d.installedCommit === 'string' ? d.installedCommit : '',
        repoCommit: typeof d.repoCommit === 'string' ? d.repoCommit : '',
        repoBehind: Boolean(d.repoBehind),
    };
}

// Admin & dev-setup scripts opened in the user's terminal (requires sudo or interactive view).
export function buildAdminCommands(scan) {
    let cmds = [
        {
            id: 'journal-vacuum',
            label: 'Vacuum systemd journals',
            desc: scan?.journalSize ? `Current: ${scan.journalSize} · keep 14 days` : 'Keep only last 14 days of logs',
            dir: null,
            cmd: ['sudo', 'journalctl', '--vacuum-time=14d'],
        },
        {
            id: 'snap-clean',
            label: 'Remove disabled snaps',
            desc: 'Remove old disabled snap revisions',
            dir: null,
            cmd: ['sudo', 'bash', '-c', 'snap list --all | awk "/disabled/{print \\$1, \\$3}" | while read -r p r; do snap remove "$p" --revision="$r"; done'],
        },
    ];
    if (scan?.devSetupDir) {
        cmds.push(
            {
                id: 'brave-policy',
                label: 'Brave Memory Saver policy',
                desc: 'Apply /etc/brave/policies/managed/memory-saver.json',
                dir: scan.devSetupDir,
                cmd: ['sudo', './scripts/configure-brave-memory-saver.sh'],
            },
            {
                id: 'nvidia-check',
                label: 'Check unused NVIDIA packages',
                desc: 'Dry-run dev-setup NVIDIA removal script',
                dir: scan.devSetupDir,
                cmd: ['sudo', './scripts/remove-nvidia.sh', '--dry-run'],
            },
            {
                id: 'swap-status',
                label: 'Inspect swap, zram & memory',
                desc: 'Show swapon --show and free -h',
                dir: scan.devSetupDir,
                cmd: ['bash', '-c', 'swapon --show; echo; free -h'],
            },
        );
    }
    return cmds;
}
