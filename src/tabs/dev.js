// Dev tab: the containers and servers on this computer.
//
//   Containers  Docker containers grouped by compose project: running,
//               restarting, paused, and those that exited with an error. A row
//               opens its logs in a terminal; its buttons restart it and stop
//               or start it; its port chips open http://localhost:PORT.
//   Ports       What listens on a TCP port: this user's processes (with the
//               folder they run in) and Docker's published ports. A row opens
//               http://localhost:PORT; stop asks once, then ends it.
//   Projects    The git repos in the folders set in Preferences, most recently
//               used first, with branch, changes and ahead/behind. A row opens
//               it in the editor; buttons open a terminal or Claude Code there.
//
// While the tab is enabled, `docker events` runs in the background (it only
// prints when a container starts, dies or stops), so a container that
// crashes, or keeps restarting, raises an alert in the notch. Lists are only
// read while the tab is open.
//
// Methods mixed into the NotchNux actor, like tabs/claude.js.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { run, killAll, watchRecords, findProgram } from '../helpers/proc.js';
import {
    terminalLaunch, parseDockerPs, visibleContainers, groupByProject, parseDockerEvent, CrashTracker, dockerError,
    parseSs, portRows, findRepos, parseGitStatus,
} from '../helpers/dev.js';
import { MAINT_ROUTINES, parseMaintScan, buildAdminCommands } from '../helpers/maintenance.js';
import { claudeBinary } from '../helpers/claude.js';
import { addPressFeedback } from '../helpers/motion.js';
import { logError } from '../helpers/log.js';
import { SYS, iconBtn } from './ledge.js';
import { text, dot, scrolled } from './claude.js';
import { VERTICAL } from '../helpers/compat.js';

const DEV_VIEWS = [['containers', 'Containers'], ['ports', 'Ports'], ['projects', 'Projects'], ['maint', 'Maint']];
const RELOAD_S = { containers: 30, ports: 5, projects: 60, maint: 60 };   // re-read an open view at most this often
const PROJECTS_SHOWN = 20;   // newest repos listed (and git-status'd)
const GIT_JOBS = 4;          // git status runs at once
const EVENT_DEBOUNCE_MS = 300;
const WATCH_RETRY_MAX_S = 60;
const ALERT_MS = 5000;
const DOCKER_EVENTS = ['start', 'die', 'kill', 'stop', 'destroy'];
const STATE_COLOR = { running: SYS.green, restarting: SYS.orange, paused: SYS.yellow };

const DevFeatures = {
    _initDev() {
        this._dev = {
            docker: findProgram('docker'),
            procs: new Map(),
            tracker: new CrashTracker(),
            watch: null, restarts: 0, restartId: 0, debounceId: 0,
            tabOpen: false,
            containers: { list: null, error: '', loading: false, at: 0, showStopped: false },
            ports: { list: null, error: '', loading: false, at: 0 },
            projects: { list: null, status: new Map(), error: '', loading: false, at: 0, gen: 0, filter: '' },
            maint: { data: null, error: '', loading: false, at: 0, armed: null, armTimer: 0, running: null, note: '', showAdmin: false },
            updateId: 0, portsId: 0,
            busy: new Set(),       // container names with an action running
        };
        this._syncDevWatch();
    },

    _destroyDev() {
        let d = this._dev;
        d.watch?.stop();
        d.watch = null;
        for (let id of ['restartId', 'debounceId', 'updateId', 'portsId']) {
            if (d[id])
                GLib.Source.remove(d[id]);
            d[id] = 0;
        }
        if (d.maint?.armTimer) {
            GLib.Source.remove(d.maint.armTimer);
            d.maint.armTimer = 0;
        }
        killAll(d.procs);
    },

    // ================================================================ docker events

    // `docker events` runs while the Dev tab is enabled (like the clipboard
    // watcher), restarting with backoff when the daemon restarts.
    _syncDevWatch() {
        let d = this._dev;
        let want = !this._destroyed && this._tabOrder.includes('dev') && !!d.docker;
        if (want && !d.watch && !d.restartId) {
            let argv = [d.docker, 'events', '--filter', 'type=container',
                ...DOCKER_EVENTS.flatMap(e => ['--filter', `event=${e}`]), '--format', '{{json .}}'];
            let watch = watchRecords(argv, '\n', line => {
                d.restarts = 0;
                this._onDockerEvent(line);
            }, () => {
                if (d.watch !== watch)
                    return;
                d.watch = null;
                // Daemon restarted or stopped: retry soon, then every minute
                // (a `docker events` that exits at once costs one spawn).
                if (this._destroyed)
                    return;
                d.restarts++;
                d.restartId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, Math.min(5 * d.restarts, WATCH_RETRY_MAX_S), () => {
                    d.restartId = 0;
                    this._syncDevWatch();
                    return GLib.SOURCE_REMOVE;
                });
            });
            d.watch = watch;
        } else if (!want) {
            d.watch?.stop();
            d.watch = null;
            if (d.restartId)
                GLib.Source.remove(d.restartId);
            d.restartId = 0;
        }
    },

    _onDockerEvent(line) {
        let d = this._dev;
        let ev = parseDockerEvent(line);
        if (!ev)
            return;
        let alert = d.tracker.add(ev);
        if (alert) {
            let loop = alert.kind === 'loop';
            let color = loop ? SYS.orange : SYS.red;
            this._pushAlert({ kind: `docker:${alert.name}`, icon: loop ? 'view-refresh-symbolic' : 'dialog-warning-symbolic',
                color, title: alert.name, value: loop ? 'keeps restarting' : `exited (${alert.exitCode})`,
                valueColor: color, ms: ALERT_MS, onClick: () => this._openDevView('containers') });
        }
        // The open list follows (one re-read per burst of events); a closed
        // tab re-reads when it opens.
        if (!d.tabOpen) {
            d.containers.at = 0;
            return;
        }
        if (d.debounceId)
            return;
        d.debounceId = GLib.timeout_add(GLib.PRIORITY_LOW, EVENT_DEBOUNCE_MS, () => {
            d.debounceId = 0;
            this._loadContainers();
            return GLib.SOURCE_REMOVE;
        });
    },

    // ================================================================ tab

    _renderDevTab() {
        let panel = new St.BoxLayout({ style_class: 'notchnux-panel nn-claude nn-dev', ...VERTICAL, x_expand: true });
        let seg = new St.BoxLayout({ style_class: 'nook-segmented', x_align: Clutter.ActorAlign.START });
        let segBtns = {};
        for (let [id, label] of DEV_VIEWS) {
            let b = new St.Button({ style_class: 'nook-segment', label, can_focus: true });
            b.connect('clicked', () => this._openDevView(id));
            seg.add_child(b);
            segBtns[id] = b;
        }
        panel.add_child(seg);

        let views = {};
        let ui = { segBtns, views };
        for (let [id] of DEV_VIEWS) {
            let view = new St.BoxLayout({ ...VERTICAL, x_expand: true });
            let head = new St.BoxLayout({ style_class: 'nn-claude-head', x_expand: true });
            let meta = text('', 'nook-card-meta', { x_expand: true });
            head.add_child(meta);
            let stoppedBtn = null;
            if (id === 'containers') {
                stoppedBtn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Show stopped', can_focus: true,
                    visible: false, y_align: Clutter.ActorAlign.CENTER });
                stoppedBtn.connect('clicked', () => {
                    this._dev.containers.showStopped = !this._dev.containers.showStopped;
                    this._updateDevTab();
                });
                head.add_child(stoppedBtn);
            }
            let refresh = iconBtn('view-refresh-symbolic', 'nook-mini-btn', () => this._loadDevView(id, true), 'Refresh');
            head.add_child(refresh);
            view.add_child(head);
            let filterEntry = null;
            if (id === 'projects') {
                filterEntry = new St.Entry({
                    style_class: 'nook-input nook-input-compact',
                    hint_text: 'Filter repositories…',
                    can_focus: true,
                    x_expand: true,
                    visible: false,
                    style: 'margin-bottom: 6px;',
                });
                this._makeTypable?.(filterEntry);
                filterEntry.clutter_text.connect('text-changed', () => {
                    this._dev.projects.filter = filterEntry.get_text();
                    this._updateProjects(ui.projects);
                });
                view.add_child(filterEntry);
            }
            let noteLabel = null;
            if (id === 'maint') {
                noteLabel = text('', 'nook-card-meta', { visible: false, style: 'margin-bottom: 4px; color: #a3bcff;' });
                view.add_child(noteLabel);
            }
            let list = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
            view.add_child(scrolled(list));
            panel.add_child(view);
            views[id] = view;
            ui[id] = { meta, list, sig: null, stoppedBtn, filterEntry, noteLabel };
        }
        this._mount(panel);
        this._devUi = ui;
        this._devTabShown();
    },

    _devTabShown() {
        this._dev.tabOpen = true;
        this._loadDevView(this._devView ??= 'containers');
        this._updateDevTab();
    },

    _leaveDevTab() {
        this._dev.tabOpen = false;
    },

    // Every 3 s while the Dev tab is on screen (_startSystemRefresh).
    _devTick() {
        this._loadDevView(this._devView);
    },

    _openDevView(id) {
        this._devView = id;
        if (this._activeTab !== 'dev' || !this.isExpanded) {
            this._openTab('dev');
            return;
        }
        this._loadDevView(id);
        this._updateDevTab();
        this._resizeDevTab();
    },

    _resizeDevTab() {
        if (this.isExpanded && this._activeTab === 'dev' && !this._presenting)
            this._resizeToContent();
    },

    // Re-read a view once it's older than RELOAD_S (or now, when `force`).
    _loadDevView(id, force = false) {
        let st = this._dev[id];
        if (!st || st.loading || (!force && Date.now() - st.at < RELOAD_S[id] * 1000))
            return;
        if (id === 'containers')
            this._loadContainers();
        else if (id === 'ports')
            this._loadPorts();
        else if (id === 'projects')
            this._loadProjects();
        else if (id === 'maint')
            this._loadMaint();
    },

    _loadContainers() {
        let d = this._dev;
        let st = d.containers;
        if (st.loading)
            return;
        if (!d.docker) {
            Object.assign(st, { list: null, error: 'Docker isn’t installed', at: Date.now() });
            this._updateDevTab();
            return;
        }
        st.loading = true;
        run([d.docker, 'ps', '-a', '--format', '{{json .}}'], { timeoutS: 10, procs: d.procs }, r => {
            st.loading = false;
            if (this._destroyed)
                return;
            st.at = Date.now();
            st.list = r.ok ? parseDockerPs(r.out) : null;
            st.error = r.ok ? '' : dockerError(r);
            this._updateDevTab();
        });
    },

    _updateDevTab() {
        let ui = this._devUi;
        if (!ui || this._destroyed)
            return;
        let view = this._devView ??= 'containers';
        for (let [id, b] of Object.entries(ui.segBtns)) {
            if (id === view)
                b.add_style_class_name('nook-segment-active');
            else
                b.remove_style_class_name('nook-segment-active');
            ui.views[id].visible = id === view;
        }
        this._updateContainers(ui.containers);
        this._updatePorts(ui.ports);
        this._updateProjects(ui.projects);
        this._updateMaint(ui.maint);
    },

    // Coalesce a burst of results (git status per repo) into one update.
    _queueDevUpdate() {
        let d = this._dev;
        if (d.updateId)
            return;
        d.updateId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            d.updateId = 0;
            this._updateDevTab();
            return GLib.SOURCE_REMOVE;
        });
    },

    _updateContainers(ui) {
        let d = this._dev;
        let st = d.containers;
        let active = st.list ? visibleContainers(st.list) : [];
        let stoppedCount = st.list ? Math.max(0, st.list.length - active.length) : 0;
        let shown = (st.list && st.showStopped) ? st.list : active;
        if (ui.stoppedBtn) {
            ui.stoppedBtn.visible = stoppedCount > 0;
            ui.stoppedBtn.set_label(st.showStopped ? 'Hide stopped' : `Show stopped (${stoppedCount})`);
        }
        let sig = JSON.stringify([st.error, st.list === null, st.showStopped,
            shown.map(c => [c.id, c.state, c.status, c.ports, d.busy.has(c.name)])]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        let running = active.filter(c => c.state === 'running').length;
        let trouble = active.length - running;
        ui.meta.set_text(st.list === null ? '' : [`${running} running`, trouble && `${trouble} need a look`,
            stoppedCount && `${stoppedCount} stopped`].filter(Boolean).join(' · '));
        ui.list.destroy_all_children();
        if (st.error || (st.list && !shown.length) || st.list === null) {
            ui.list.add_child(this._devEmpty('system-run-symbolic',
                st.error || (st.list === null ? 'Reading containers…' : 'No containers running')));
        } else {
            for (let [project, cs] of groupByProject(shown)) {
                ui.list.add_child(text(project || 'Other containers', 'nook-card-eyebrow nn-claude-group'));
                for (let c of cs)
                    ui.list.add_child(this._buildContainerRow(c));
            }
        }
        this._resizeDevTab();
    },

    _devEmpty(icon, message) {
        let empty = new St.BoxLayout({ style_class: 'nook-empty', ...VERTICAL, x_expand: true });
        empty.add_child(new St.Icon({ icon_name: icon, icon_size: 22, style_class: 'nook-dim',
            x_align: Clutter.ActorAlign.CENTER }));
        empty.add_child(new St.Label({ text: message, style_class: 'nook-empty-title', x_align: Clutter.ActorAlign.CENTER }));
        return empty;
    },

    // [● name / image · status] [:port …] [↻] [■ or ▶]; the row opens its logs.
    _buildContainerRow(c) {
        let d = this._dev;
        let busy = d.busy.has(c.name);
        let up = c.state === 'running' || c.state === 'restarting' || c.state === 'paused';
        let color = STATE_COLOR[c.state] ?? SYS.red;
        let line = new St.BoxLayout({ style_class: 'nn-claude-session', x_expand: true });
        if (busy)
            line.opacity = 128;
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true, reactive: !busy,
            accessible_name: `Logs of ${c.name}` });
        let row = new St.BoxLayout({ x_expand: true });
        row.add_child(dot(color));
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(c.name, 'nn-claude-name'));
        col.add_child(text(`${c.image} · ${c.status}`, 'nook-card-meta'));
        row.add_child(col);
        btn.set_child(row);
        btn.connect('clicked', () => this._openTerminal(null, [d.docker, 'logs', '-f', '--tail', '200', c.name], { hold: true }));
        addPressFeedback(btn);
        line.add_child(btn);
        for (let p of c.state === 'running' ? c.ports.slice(0, 1) : []) {
            let chip = new St.Button({ style_class: 'nn-chip-subtle', label: `:${p.port}`, can_focus: true,
                y_align: Clutter.ActorAlign.CENTER, accessible_name: `Open http://localhost:${p.port}` });
            chip.connect('clicked', () => this._openUrl(`http://localhost:${p.port}`));
            line.add_child(chip);
        }
        let act = (icon, args, name) => {
            let b = iconBtn(icon, 'nook-mini-btn', () => this._dockerAction(c.name, args), name);
            b.reactive = !busy;
            line.add_child(b);
        };
        act('view-refresh-symbolic', ['restart', c.name], `Restart ${c.name}`);
        if (c.state === 'restarting') {
            let stopLoop = new St.Button({ style_class: 'nn-dev-chip', label: 'Stop loop', can_focus: true,
                y_align: Clutter.ActorAlign.CENTER, reactive: !busy,
                accessible_name: `Disable auto-restart and stop ${c.name}` });
            stopLoop.connect('clicked', () => this._stopContainerLoop(c.name));
            line.add_child(stopLoop);
        }
        if (up)
            act('media-playback-stop-symbolic', ['stop', c.name], `Stop ${c.name}`);
        else
            act('media-playback-start-symbolic', ['start', c.name], `Start ${c.name}`);
        return line;
    },

    _dockerAction(name, args) {
        let d = this._dev;
        if (d.busy.has(name))
            return;
        d.busy.add(name);
        this._updateDevTab();
        run([d.docker, ...args], { timeoutS: 60, procs: d.procs }, r => {
            d.busy.delete(name);
            if (this._destroyed)
                return;
            if (!r.ok)
                this._pushAlert({ kind: `docker:${name}`, icon: 'dialog-warning-symbolic', color: SYS.red, title: name,
                    value: `${args[0]} failed: ${dockerError(r)}`, valueColor: SYS.red, ms: ALERT_MS });
            this._loadContainers();
            if (this._devView === 'ports')
                this._loadPorts();
        });
    },

    _stopContainerLoop(name) {
        let d = this._dev;
        if (d.busy.has(name) || !d.docker)
            return;
        d.busy.add(name);
        this._updateDevTab();
        run([d.docker, 'update', '--restart=no', name], { timeoutS: 15, procs: d.procs }, r1 => {
            if (this._destroyed)
                return;
            if (!r1.ok) {
                d.busy.delete(name);
                this._pushAlert({ kind: `docker:${name}`, icon: 'dialog-warning-symbolic', color: SYS.red, title: name,
                    value: `update failed: ${dockerError(r1)}`, valueColor: SYS.red, ms: ALERT_MS });
                this._updateDevTab();
                return;
            }
            run([d.docker, 'stop', name], { timeoutS: 30, procs: d.procs }, r2 => {
                d.busy.delete(name);
                if (this._destroyed)
                    return;
                if (!r2.ok)
                    this._pushAlert({ kind: `docker:${name}`, icon: 'dialog-warning-symbolic', color: SYS.red, title: name,
                        value: `stop failed: ${dockerError(r2)}`, valueColor: SYS.red, ms: ALERT_MS });
                this._loadContainers();
                if (this._devView === 'maint')
                    this._loadMaint();
            });
        });
    },

    // ================================================================ maintenance

    _maintScriptPath() {
        return Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
            .get_child('tools').get_child('maint.sh').get_path();
    },

    _loadMaint() {
        let d = this._dev;
        let st = d.maint;
        if (st.loading)
            return;
        st.loading = true;
        run(['bash', this._maintScriptPath(), 'scan'], { timeoutS: 15, procs: d.procs }, r => {
            st.loading = false;
            if (this._destroyed)
                return;
            st.at = Date.now();
            let parsed = r.ok ? parseMaintScan(r.out) : null;
            st.data = parsed;
            st.error = parsed ? '' : (r.err?.trim() || 'Maintenance scan failed');
            this._updateDevTab();
        });
    },

    _runMaintRoutine(id) {
        let d = this._dev;
        let st = d.maint;
        if (st.running)
            return;
        st.running = id;
        st.armed = null;
        st.note = `Running ${id}…`;
        this._updateDevTab();
        run(['bash', this._maintScriptPath(), 'run', id], { timeoutS: 60, procs: d.procs }, r => {
            st.running = null;
            if (this._destroyed)
                return;
            let lines = String(r.ok ? r.out : (r.err || r.out)).split('\n').map(l => l.trim()).filter(Boolean);
            let msg = lines[lines.length - 1] || (r.ok ? 'Done' : 'Failed');
            st.note = msg;
            this._pushAlert({
                kind: 'maint', ms: 4500,
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: r.ok ? 'Maintenance done' : 'Maintenance failed',
                value: msg.slice(0, 60), valueColor: r.ok ? SYS.green : SYS.red,
            });
            this._loadMaint();
        });
    },

    _updateMaint(ui) {
        if (!ui)
            return;
        let st = this._dev.maint;
        let sig = JSON.stringify([st.loading, st.error, st.running, st.armed, st.note, st.data]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        let data = st.data;
        let failedCount = data ? data.failedSystem.length + data.failedUser.length : 0;
        ui.meta.set_text(st.error || (!data ? 'Scanning…'
            : [failedCount ? `${failedCount} failed unit(s)` : 'Systemd healthy',
                data.stoppedContainers ? `${data.stoppedContainers} stopped` : null,
                data.journalSize ? `journal ${data.journalSize}` : null].filter(Boolean).join(' · ')));
        if (ui.noteLabel) {
            ui.noteLabel.visible = Boolean(st.note);
            ui.noteLabel.set_text(st.note || '');
        }

        ui.list.destroy_all_children();
        if (st.error && !data) {
            ui.list.add_child(this._devEmpty('dialog-warning-symbolic', st.error));
            this._resizeDevTab();
            return;
        }
        if (!data) {
            ui.list.add_child(this._devEmpty('view-refresh-symbolic', 'Scanning system health…'));
            this._resizeDevTab();
            return;
        }

        // ---- Systemd & Extension ----
        ui.list.add_child(text('SYSTEMD & EXTENSION', 'nook-card-eyebrow nn-claude-group'));
        let units = [...data.failedSystem, ...data.failedUser];
        if (!units.length) {
            let okRow = new St.BoxLayout({ style_class: 'nn-maint-row', x_expand: true });
            okRow.add_child(dot(SYS.green));
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
            col.add_child(text('All systemd units healthy', 'nn-claude-name'));
            okRow.add_child(col);
            ui.list.add_child(okRow);
        } else {
            for (let u of units) {
                let row = new St.BoxLayout({ style_class: 'nn-maint-row', x_expand: true });
                row.add_child(dot(SYS.red));
                let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
                col.add_child(text(u.unit, 'nn-claude-name'));
                col.add_child(text(`${u.scope} · ${u.sub}${u.description ? ` · ${u.description}` : ''}`, 'nook-card-meta'));
                row.add_child(col);
                let logsBtn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Logs', can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER, accessible_name: `Logs for ${u.unit}` });
                let cmd = u.scope === 'user'
                    ? ['journalctl', '--user', '-u', u.unit, '-n', '60', '--no-pager']
                    : ['journalctl', '-u', u.unit, '-n', '60', '--no-pager'];
                logsBtn.connect('clicked', () => this._openTerminal(null, cmd, { hold: true }));
                row.add_child(logsBtn);
                ui.list.add_child(row);
            }
        }
        {
            let extRow = new St.BoxLayout({ style_class: 'nn-maint-row', x_expand: true });
            extRow.add_child(dot(data.repoBehind ? SYS.orange : SYS.green));
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
            col.add_child(text('NotchNux', 'nn-claude-name'));
            let cmt = data.installedCommit && data.repoCommit
                ? (data.repoBehind ? `Installed ${data.installedCommit} · repo ${data.repoCommit}` : `Up to date (${data.installedCommit})`)
                : 'Pull from remote & reinstall';
            col.add_child(text(cmt, 'nook-card-meta'));
            extRow.add_child(col);
            let btn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Update', can_focus: true,
                y_align: Clutter.ActorAlign.CENTER });
            btn.connect('clicked', () => this._reinstallNotchNux?.());
            extRow.add_child(btn);
            ui.list.add_child(extRow);
        }

        // ---- Quick Cleanup Routines ----
        ui.list.add_child(text('CLEANUP ROUTINES', 'nook-card-eyebrow nn-claude-group'));
        let detailOf = id => {
            if (id === 'docker-stop-loops') return data.restartingContainers.length ? `${data.restartingContainers.length} restarting` : 'none restarting';
            if (id === 'docker-prune-containers') return `${data.stoppedContainers} stopped`;
            if (id === 'docker-prune-images') return data.dockerReclaimable || 'dangling images';
            if (id === 'go-clean-cache') return data.goCacheSize || 'clean';
            if (id === 'uv-cache-prune') return data.uvCacheSize || 'clean';
            if (id === 'npm-cache-clean') return data.npmCacheSize || 'clean';
            return '';
        };
        for (let r of MAINT_ROUTINES) {
            let row = new St.BoxLayout({ style_class: 'nn-maint-row', x_expand: true });
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
            col.add_child(text(r.label, 'nn-claude-name'));
            let info = detailOf(r.id);
            col.add_child(text(info ? `${info} · ${r.desc}` : r.desc, 'nook-card-meta'));
            row.add_child(col);
            let isRunning = st.running === r.id;
            let armed = st.armed === r.id;
            let btn = new St.Button({
                style_class: armed ? 'nn-btn-danger' : 'nn-chip-subtle',
                label: isRunning ? '…' : armed ? 'Confirm?' : 'Run',
                can_focus: true,
                reactive: !st.running,
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.connect('clicked', () => {
                if (r.confirm && !armed) {
                    st.armed = r.id;
                    if (st.armTimer) GLib.Source.remove(st.armTimer);
                    st.armTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                        st.armTimer = 0;
                        if (st.armed === r.id) {
                            st.armed = null;
                            if (!this._destroyed) this._updateDevTab();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                    this._updateDevTab();
                    return;
                }
                if (st.armTimer) {
                    GLib.Source.remove(st.armTimer);
                    st.armTimer = 0;
                }
                st.armed = null;
                this._runMaintRoutine(r.id);
            });
            row.add_child(btn);
            ui.list.add_child(row);
        }

        // ---- Collapsible Admin & dev-setup scripts ----
        let adminCmds = buildAdminCommands(data);
        let adminToggle = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
            style: 'margin-top: 4px;' });
        let atRow = new St.BoxLayout({ x_expand: true });
        atRow.add_child(text(`ADMIN & SCRIPTS (${adminCmds.length})`, 'nook-card-eyebrow', { x_expand: true }));
        atRow.add_child(text(st.showAdmin ? '▾' : '▸', 'nook-card-meta'));
        adminToggle.set_child(atRow);
        adminToggle.connect('clicked', () => {
            st.showAdmin = !st.showAdmin;
            this._updateDevTab();
        });
        ui.list.add_child(adminToggle);
        if (st.showAdmin) {
            for (let a of adminCmds) {
                let row = new St.BoxLayout({ style_class: 'nn-maint-row', x_expand: true });
                let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
                col.add_child(text(a.label, 'nn-claude-name'));
                col.add_child(text(a.desc, 'nook-card-meta'));
                row.add_child(col);
                let btn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Terminal', can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER });
                btn.connect('clicked', () => this._openTerminal(a.dir, a.cmd, { hold: true }));
                row.add_child(btn);
                ui.list.add_child(row);
            }
        }
        this._resizeDevTab();
    },

    // ================================================================ ports

    _loadPorts() {
        let d = this._dev;
        let st = d.ports;
        if (st.loading)
            return;
        let ss = findProgram('ss');
        if (!ss) {
            Object.assign(st, { list: null, error: 'ss (iproute2) isn’t installed', at: Date.now() });
            this._updateDevTab();
            return;
        }
        // Published container ports are matched against the container list.
        if (d.docker && Date.now() - d.containers.at > RELOAD_S.containers * 1000)
            this._loadContainers();
        st.loading = true;
        run([ss, '-ltnpH'], { timeoutS: 5, procs: d.procs }, r => {
            st.loading = false;
            if (this._destroyed)
                return;
            st.at = Date.now();
            st.list = r.ok ? parseSs(r.out) : null;
            st.error = r.ok ? '' : (r.err?.trim() || 'ss failed');
            this._updateDevTab();
        });
    },

    _updatePorts(ui) {
        let d = this._dev;
        let st = d.ports;
        let { rows, hidden } = st.list ? portRows(st.list, d.containers.list ?? []) : { rows: [], hidden: 0 };
        let sig = JSON.stringify([st.error, st.list === null, rows, hidden, [...d.busy]]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        ui.meta.set_text(st.list === null ? '' : [`${rows.length} listening`,
            hidden && `${hidden} system ${hidden === 1 ? 'port' : 'ports'} hidden`].filter(Boolean).join(' · '));
        ui.list.destroy_all_children();
        if (st.error || !rows.length) {
            ui.list.add_child(this._devEmpty('network-server-symbolic',
                st.error || (st.list === null ? 'Reading ports…' : 'Nothing of yours is listening')));
        } else {
            for (let r of rows)
                ui.list.add_child(this._buildPortRow(r));
        }
        this._resizeDevTab();
    },

    // [:8000  uvicorn / dlhsead-api  local] [■]; the row opens it in the browser.
    _buildPortRow(r) {
        let busy = this._dev.busy.has(r.container ?? `pid:${r.pid}`);
        let line = new St.BoxLayout({ style_class: 'nn-claude-session', x_expand: true });
        if (busy)
            line.opacity = 128;
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true, reactive: !busy,
            accessible_name: `Open http://localhost:${r.port}` });
        let row = new St.BoxLayout({ x_expand: true });
        row.add_child(text(`:${r.port}`, 'nn-dev-port'));
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(r.name, 'nn-claude-name'));
        let where = r.container ? 'Docker container' : this._procFolder(r.pid);
        if (where)
            col.add_child(text(where, 'nook-card-meta'));
        row.add_child(col);
        let scopeLbl = text(r.local ? 'local' : 'network', 'nn-claude-state',
            { style: `color: ${r.local ? 'rgba(255, 255, 255, 0.45)' : SYS.orange};` });
        if (r.local)
            scopeLbl.opacity = 155;
        row.add_child(scopeLbl);
        btn.set_child(row);
        btn.connect('clicked', () => this._openUrl(`http://localhost:${r.port}`));
        addPressFeedback(btn);
        line.add_child(btn);
        let stop = iconBtn('media-playback-stop-symbolic', 'nook-mini-btn',
            () => this._armOrRun(stop, () => this._stopPort(r), { label: 'Stop?', icon: 'media-playback-stop-symbolic' }),
            `Stop ${r.name}`);
        stop.reactive = !busy;
        line.add_child(stop);
        return line;
    },

    // The folder a process runs in, as "~/…" (its own, so readable).
    _procFolder(pid) {
        try {
            let dir = GLib.file_read_link(`/proc/${pid}/cwd`);
            let home = GLib.get_home_dir();
            return dir === home ? '~' : dir.startsWith(`${home}/`) ? `~/${dir.slice(home.length + 1)}` : dir;
        } catch (e) {
            return '';
        }
    },

    // A container: docker stop. A process of ours: SIGTERM, then re-read.
    _stopPort(r) {
        if (r.container) {
            this._dockerAction(r.container, ['stop', r.container]);
            return;
        }
        let d = this._dev;
        let key = `pid:${r.pid}`;
        d.busy.add(key);
        this._updateDevTab();
        run(['kill', '-TERM', String(r.pid)], { timeoutS: 5, procs: d.procs }, () => {
            d.busy.delete(key);
            if (this._destroyed)
                return;
            // Give it a moment to close its socket.
            if (d.portsId)
                GLib.Source.remove(d.portsId);
            d.portsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                d.portsId = 0;
                this._loadPorts();
                return GLib.SOURCE_REMOVE;
            });
        });
    },

    // ================================================================ projects

    // Preferences changed the folders: forget what was found.
    _onDevRootsChanged() {
        let st = this._dev.projects;
        st.gen++;   // a scan still running is for the old folders
        Object.assign(st, { list: null, at: 0 });
        st.status.clear();
        if (this._dev.tabOpen && this._devView === 'projects')
            this._loadProjects();
        this._updateDevTab();
    },

    async _loadProjects() {
        let st = this._dev.projects;
        if (st.loading)
            return;
        st.loading = true;
        let gen = st.gen;
        let roots = this._config.devProjectRoots;
        let list = [];
        try {
            list = roots.length ? await findRepos(roots) : [];
        } catch (e) {
            logError('Looking for git repositories', e);
        }
        st.loading = false;
        if (this._destroyed)
            return;
        if (gen !== st.gen) {
            if (this._dev.tabOpen && this._devView === 'projects')
                this._loadProjects();
            return;
        }
        Object.assign(st, { list, at: Date.now() });
        this._updateDevTab();
        this._loadGitStatus(list.slice(0, PROJECTS_SHOWN));
    },

    // `git status` for each shown repo, GIT_JOBS at a time. --no-optional-locks:
    // never take the index lock (a commit running in a terminal could fail).
    // core.fsmonitor=false: a repo's own .git/config can name a program for
    // git status to run; a folder nobody opened mustn't run anything.
    // ponytail: clean/smudge filters a repo configures can still run on a
    // stat-dirty file, as with any shell prompt that shows git status.
    _loadGitStatus(repos) {
        let d = this._dev;
        let git = findProgram('git');
        if (!git)
            return;
        let queue = [...repos];
        let next = () => {
            let r = queue.shift();
            if (!r || this._destroyed)
                return;
            run([git, '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', r.path, 'status', '--porcelain=v2', '--branch'],
                { timeoutS: 10, procs: d.procs }, res => {
                    if (this._destroyed)
                        return;
                    if (res.ok)
                        d.projects.status.set(r.path, parseGitStatus(res.out));
                    this._queueDevUpdate();
                    next();
                });
        };
        for (let i = 0; i < GIT_JOBS; i++)
            next();
    },

    _updateProjects(ui) {
        let st = this._dev.projects;
        let roots = this._config.devProjectRoots;
        let all = st.list ?? [];
        if (ui.filterEntry)
            ui.filterEntry.visible = all.length > 6;
        let q = String(st.filter || '').trim().toLowerCase();
        let filtered = q ? all.filter(r => `${r.name} ${r.rel}`.toLowerCase().includes(q)) : all;
        let shown = filtered.slice(0, PROJECTS_SHOWN);
        let sig = JSON.stringify([roots, st.list === null, all.length, q, shown.map(r => [r.path, st.status.get(r.path)])]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        let more = filtered.length - shown.length;
        ui.meta.set_text(!roots.length || st.list === null ? ''
            : [`${filtered.length}${q ? `/${all.length}` : ''} ${filtered.length === 1 ? 'repo' : 'repos'}, latest first`, more > 0 && `${more} older not shown`]
                .filter(Boolean).join(' · '));
        ui.list.destroy_all_children();
        if (!roots.length) {
            let empty = this._devEmpty('folder-symbolic', 'Choose your project folders in Preferences');
            let open = new St.Button({ style_class: 'nook-clear-btn', label: 'Open Preferences', can_focus: true,
                x_align: Clutter.ActorAlign.CENTER });
            open.connect('clicked', () => {
                this._collapseImmediately();
                this.extension.openPreferences();
            });
            empty.add_child(open);
            ui.list.add_child(empty);
        } else if (!shown.length) {
            ui.list.add_child(this._devEmpty('folder-symbolic',
                st.list === null ? 'Looking for repositories…' : 'No git repositories in those folders'));
        } else {
            for (let r of shown)
                ui.list.add_child(this._buildProjectRow(r, st.status.get(r.path)));
        }
        this._resizeDevTab();
    },

    // [name / parent · branch   3 changed  ↑2 ↓1] [terminal] [claude]; the
    // row opens it in the editor (or the file manager without one).
    _buildProjectRow(r, gs) {
        let line = new St.BoxLayout({ style_class: 'nn-claude-session', x_expand: true });
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
            accessible_name: `Open ${r.name}` });
        let row = new St.BoxLayout({ x_expand: true });
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(r.name, 'nn-claude-name'));
        let meta = [r.rel, gs && (gs.branch ?? 'detached')].filter(Boolean).join(' · ');
        if (meta)
            col.add_child(text(meta, 'nook-card-meta'));
        row.add_child(col);
        if (gs?.changed)
            row.add_child(text(`${gs.changed} changed`, 'nn-claude-state', { style: `color: ${SYS.orange};` }));
        let ab = [gs?.ahead && `↑${gs.ahead}`, gs?.behind && `↓${gs.behind}`].filter(Boolean).join(' ');
        if (ab)
            row.add_child(text(ab, 'nn-claude-state', { style: `color: ${SYS.blue};` }));
        btn.set_child(row);
        btn.connect('clicked', () => {
            if (!this._openInEditor([r.path]))
                this._openUrl(Gio.File.new_for_path(r.path).get_uri());
        });
        addPressFeedback(btn);
        line.add_child(btn);
        line.add_child(iconBtn('utilities-terminal-symbolic', 'nook-mini-btn', () => this._openTerminal(r.path),
            `Open a terminal in ${r.name}`));
        let claude = claudeBinary();
        if (claude) {
            let c = new St.Button({ style_class: 'nn-dev-chip', label: 'claude', can_focus: true,
                y_align: Clutter.ActorAlign.CENTER, accessible_name: `Start Claude Code in ${r.name}` });
            c.connect('clicked', () => this._openTerminal(r.path, [claude]));
            addPressFeedback(c);
            line.add_child(c);
        }
        return line;
    },

    // ================================================================ launching

    // Open the terminal picked in Preferences in `dir` running `cmd`.
    _openTerminal(dir, cmd = [], opts = {}) {
        let how = terminalLaunch(this._config.devTerminal, dir, cmd, opts);
        if (!how) {
            logError('No terminal launcher (xdg-terminal-exec) found');
            return;
        }
        this._collapseImmediately();
        if (how.argv) {
            try {
                Gio.Subprocess.new(how.argv, Gio.SubprocessFlags.NONE);
            } catch (e) {
                logError('Couldn’t open a terminal', e);
            }
            return;
        }
        if (!how.file) {
            this._openUrl(how.uri);
            return;
        }
        // Warp runs a command from a Tab Config file: write it, then open it.
        let file = Gio.File.new_for_path(how.file);
        try {
            file.get_parent().make_directory_with_parents(null);
        } catch (e) {
            // already there
        }
        file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(how.text)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                try {
                    f.replace_contents_finish(res);
                } catch (e) {
                    logError('Couldn’t write the Warp tab config', e);
                    return;
                }
                if (!this._destroyed)
                    this._openUrl(how.uri);
            });
    },

    _openUrl(url) {
        this._collapseImmediately();
        try {
            Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1));
        } catch (e) {
            logError(`Couldn’t open ${url}`, e);
        }
    },
};

export function installDev(proto) {
    for (let [name, fn] of Object.entries(DevFeatures))
        proto[name] = fn;
}
