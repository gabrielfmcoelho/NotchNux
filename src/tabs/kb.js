// Knowledge Base (dev-kb + QMD) Control Center — extracted from tabs/claude.js.
// Methods mixed into the NotchNux actor via installKb(NotchNux.prototype).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { run } from '../helpers/proc.js';
import {
    KB_VAULT_NAME, obsidianOpenUri, obsidianGraphUri,
    searchKbIndex, parseKbState, filterVisibleTasks,
    parseAskResponse, extractRepoNames, buildProcessArgs,
    parseInsightsPayload, formatProviderStatus,
    normalizeTask, taskSignature, formatProcessButtonLabel,
    filterAndSortRepos, parseConfigEnv, repoHubPath, parseInboxMeta,
} from '../helpers/kb.js';
import { readTextAsync } from '../helpers/productivity.js';
import { accentHex } from '../helpers/widgets.js';
import { logError } from '../helpers/log.js';
import { SYS, iconBtn } from './ledge.js';
import { VERTICAL } from '../helpers/compat.js';
import { text, scrolled } from './claude.js';

const HOME_DIR = GLib.get_home_dir();
const ALERT_MS = 4000;
const CONFIRM_MS = 3000;
const read = (path, cancellable) => new Promise(resolve => readTextAsync(path, cancellable, resolve));

function listMdDirAsync(dirPath, cancellable) {
    return new Promise((resolve) => {
        try {
            const dir = Gio.File.new_for_path(dirPath);
            dir.enumerate_children_async(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (src, res) => {
                    try {
                        const en = src.enumerate_children_finish(res);
                        const names = [];
                        let info;
                        while ((info = en.next_file(null)) !== null) {
                            const n = info.get_name();
                            if (n.endsWith('.md'))
                                names.push(n);
                        }
                        en.close(null);
                        resolve(names);
                    } catch (e) {
                        resolve([]);
                    }
                },
            );
        } catch (e) {
            resolve([]);
        }
    });
}

function defaultKbState() {
    return {
        sub: 'insights',
        prevSub: 'insights',
        query: '',
        indexMd: '',
        state: null,
        inboxMeta: new Map(),
        loading: false,
        loadSeq: 0,
        at: 0,
        vec: null,
        insights: null,
        chat: [],
        asking: false,
        searchRes: null,
        searching: false,
        maintBusy: false,
        jobLaunchMs: 0,
        embedLog: '',
        embedTimer: 0,
        tasksTimer: 0,
        showEmbedLog: false,
        jobExpanded: false,
        mode: 'search',   // 'search' (Search / Ask) | 'learn' | 'note'
        repoFilter: 'unanalyzed',
        batchLimit: 5,
        processSteps: { openwiki: false, sync: true, analyze: true, extract: false, guide: false, embed: true, lint: true },
        armedDiscard: null,
        armedQmd: false,
        armedProcessAll: false,
        armedStopJob: false,
        armTimer: 0,
        vaultPath: `${HOME_DIR}/Projetos/pessoal/${KB_VAULT_NAME}`,
        cachePath: `${HOME_DIR}/.cache/${KB_VAULT_NAME}`,
    };
}

function localYearMonth() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const KbFeatures = {
    _initKbState() {
        return defaultKbState();
    },

    _buildKbView() {
        let kbView = new St.BoxLayout({ ...VERTICAL, x_expand: true });

        // Row 1: unified Search/Ask | Learn | + Note input bar
        let kbSearchRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 6px;' });
        let kbEntry = new St.Entry({
            hint_text: 'Search index / Enter to Ask dev-kb…',
            can_focus: true,
            x_expand: true,
            style_class: 'nook-input nook-input-compact',
        });
        this._makeTypable(kbEntry);
        kbEntry.clutter_text.connect('text-changed', () => {
            let kb = this._claude.kb;
            if (kb.mode !== 'search')
                return;
            kb.query = kbEntry.get_text();
            if (kb.query.trim()) {
                if (kb.sub !== 'repos')
                    kb.sub = 'search';
            } else if (kb.sub === 'search') {
                kb.sub = kb.prevSub || 'insights';
            }
            this._updateKbView(this._claudeUi?.kb);
        });
        kbEntry.clutter_text.connect('activate', () => {
            let kb = this._claude.kb;
            let q = kbEntry.get_text().trim();
            if (!q)
                return;
            if (kb.mode === 'learn') {
                kbEntry.set_text('');
                this._learnKbTopic(q, false, 'quick');
            } else if (kb.mode === 'note') {
                kbEntry.set_text('');
                this._kbQuickCapture(q);
            } else {
                this._searchKbAgentic(q);
            }
        });
        kbSearchRow.add_child(kbEntry);

        let kbModeBtn = new St.Button({
            style_class: 'nn-chip-subtle',
            label: 'Search/Ask',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Cycle input mode: Search/Ask, Learn, + Note',
        });
        kbModeBtn.connect('clicked', () => {
            let kb = this._claude.kb;
            let modes = ['search', 'learn', 'note'];
            kb.mode = modes[(modes.indexOf(kb.mode) + 1) % modes.length];
            const hints = {
                search: 'Search index / Enter to Ask dev-kb…',
                learn: 'Research & document topic into inbox/…',
                note: 'Sanitized quick capture (#pitfall @repo)…',
            };
            kbEntry.set_hint_text(hints[kb.mode]);
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbSearchRow.add_child(kbModeBtn);

        let kbClearBtn = new St.Button({
            style_class: 'nn-chip-subtle',
            label: 'Clear',
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        kbClearBtn.connect('clicked', () => {
            let kb = this._claude.kb;
            kb.searchRes = null;
            kb.chat = [];
            kb.query = '';
            kbEntry.set_text('');
            if (kb.sub === 'search')
                kb.sub = kb.prevSub || 'insights';
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbSearchRow.add_child(kbClearBtn);
        kbSearchRow.add_child(iconBtn('view-refresh-symbolic', 'nook-mini-btn', () => this._loadKbState(true), 'Refresh KB'));
        kbView.add_child(kbSearchRow);

        // Row 2: 4 Clean Navigation Tabs (Health | Repos | Tasks | Inbox)
        let kbStatRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px; margin-bottom: 6px;' });
        let kbKpis = {};
        let kbStatBtns = {};
        for (let [tabId, kkey, klabel] of [
            ['insights', 'stale', 'Health'],
            ['repos', 'repos', 'Repos'],
            ['tasks', 'activeTasks', 'Tasks'],
            ['inbox', 'inbox', 'Inbox'],
        ]) {
            let b = new St.Button({ style_class: 'nn-kb-stat', x_expand: true, can_focus: true });
            let inner = new St.BoxLayout({ x_expand: true, style: 'spacing: 4px;' });
            let lbl = text(klabel, 'nook-card-meta', { x_expand: true });
            let val = text('0', 'nn-claude-name');
            inner.add_child(lbl);
            inner.add_child(val);
            b.set_child(inner);
            b.connect('clicked', () => {
                let kb = this._claude.kb;
                kb.prevSub = tabId;
                kb.sub = tabId;
                if (this._claudeUi?.kb?.scroll?.vadjustment)
                    this._claudeUi.kb.scroll.vadjustment.value = 0;
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            });
            kbStatRow.add_child(b);
            kbKpis[kkey] = val;
            kbStatBtns[tabId] = b;
        }
        kbView.add_child(kbStatRow);

        // Conditional compact Job Banner (0px when idle)
        let kbEmbedBox = new St.BoxLayout({ style_class: 'nn-kb-job-banner', ...VERTICAL, x_expand: true, visible: false });
        let kbEmbedHead = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
        let kbEmbedTitle = text('Job output', 'nook-card-meta', { x_expand: true });
        kbEmbedHead.add_child(kbEmbedTitle);
        let kbToggleLinesBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Lines', can_focus: true,
            accessible_name: 'Expand or collapse live job log lines' });
        kbToggleLinesBtn.connect('clicked', () => {
            this._claude.kb.jobExpanded = !this._claude.kb.jobExpanded;
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbEmbedHead.add_child(kbToggleLinesBtn);
        let kbTailBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Log', can_focus: true,
            accessible_name: 'Tail job-latest.log in terminal' });
        kbTailBtn.connect('clicked', () => this._openKbEmbedLog());
        kbEmbedHead.add_child(kbTailBtn);
        let kbStopJobBtn = new St.Button({ style_class: 'nn-btn-danger-ghost', label: 'Stop', can_focus: true,
            visible: false, style: 'height: 24px; padding: 0 8px;',
            accessible_name: 'Cancel active KB job (click twice to confirm)' });
        kbStopJobBtn.connect('clicked', () => this._armCancelKbJob());
        kbEmbedHead.add_child(kbStopJobBtn);
        let kbHideBtn = new St.Button({ style_class: 'nn-kb-stage', label: '×', can_focus: true,
            accessible_name: 'Dismiss job banner' });
        kbHideBtn.connect('clicked', () => {
            this._claude.kb.showEmbedLog = false;
            this._claude.kb.jobExpanded = false;
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbEmbedHead.add_child(kbHideBtn);
        kbEmbedBox.add_child(kbEmbedHead);
        let kbEmbedLines = new St.Label({ text: '', style_class: 'nook-card-meta', visible: false });
        kbEmbedLines.clutter_text.line_wrap = true;
        kbEmbedLines.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        kbEmbedBox.add_child(kbEmbedLines);
        kbView.add_child(kbEmbedBox);

        let kbList = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        let kbScroll = scrolled(kbList);
        kbView.add_child(kbScroll);

        return {
            view: kbView,
            ui: {
                modeBtn: kbModeBtn, kpis: kbKpis, statBtns: kbStatBtns, entry: kbEntry,
                clearBtn: kbClearBtn, toggleLinesBtn: kbToggleLinesBtn, hideBtn: kbHideBtn,
                stopJobBtn: kbStopJobBtn, embedBox: kbEmbedBox, embedTitle: kbEmbedTitle,
                embedLines: kbEmbedLines, scroll: kbScroll, list: kbList, sig: null,
            },
        };
    },

    _kbPaths() {
        let kb = this._claude?.kb;
        return {
            vault: kb?.vaultPath || `${HOME_DIR}/Projetos/pessoal/${KB_VAULT_NAME}`,
            cache: kb?.cachePath || `${HOME_DIR}/.cache/${KB_VAULT_NAME}`,
        };
    },

    _openObsidianUri(uri) {
        if (this.isExpanded)
            this._collapseImmediately();
        try {
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (e) {
            logError(`Couldn't open URI ${uri}`, e);
            this._pushAlert({ kind: 'kb-err', icon: 'dialog-warning-symbolic', color: SYS.orange,
                title: 'Obsidian', value: 'URI handler unavailable', ms: ALERT_MS });
        }
    },

    _openKbGraph() {
        let hasAdv = Boolean(this._claude.kb.state?.hasAdvancedUri);
        if (!this._claude.kb.state) {
            let { vault } = this._kbPaths();
            hasAdv = Gio.File.new_for_path(`${vault}/.obsidian/plugins/obsidian-advanced-uri/main.js`).query_exists(null);
        }
        this._openObsidianUri(obsidianGraphUri(KB_VAULT_NAME, hasAdv));
    },

    _openKbDaily() {
        let d = new Date();
        let iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `daily/${iso}`));
    },

    _openKbGuides() {
        this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, '_dashboards/06-guides-catalog'));
    },

    _openKbSub(sub) {
        let valid = ['insights', 'repos', 'tasks', 'inbox', 'search'];
        let mapped = sub === 'ask' ? 'search' : sub;
        this._claude.kb.sub = valid.includes(mapped) ? mapped : 'insights';
        if (mapped === 'search')
            this._claude.kb.mode = 'search';
        this._openClaudeView('kb');
    },

    _markKbJobLaunched(label) {
        let kb = this._claude.kb;
        kb.maintBusy = true;
        kb.jobLaunchMs = Date.now();
        kb.showEmbedLog = true;
        kb.embedLog = label;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        this._startKbEmbedPoll(true);
    },

    _generateKbGuide(topic) {
        let t = String(topic ?? '').trim();
        let kb = this._claude.kb;
        if (!t || kb.maintBusy)
            return;
        this._markKbJobLaunched(`Generating guide: ${t}…`);
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'generate-guide', t, '--out', 'inbox'],
            { timeoutS: 180, procs: this._claude.procs }, (r) => {
                if (this._destroyed) return;
                kb.maintBusy = false;
                this._stopKbEmbedPoll();
                this._pollKbEmbedLog();
                if (r.ok) {
                    kb.sub = 'inbox';
                    this._pushAlert({ kind: 'kb-guide', icon: 'object-select-symbolic', color: SYS.green,
                        title: 'dev-kb', value: 'Guide draft saved to inbox', ms: ALERT_MS });
                } else {
                    this._pushAlert({ kind: 'kb-guide-err', icon: 'dialog-warning-symbolic', color: SYS.red,
                        title: 'dev-kb', value: 'Guide generation failed', ms: ALERT_MS });
                }
                this._loadKbState(true);
            });
    },

    _learnKbTopic(topic, academic = false, depth = 'quick') {
        let t = String(topic ?? '').trim();
        let kb = this._claude.kb;
        if (!t || kb.maintBusy)
            return;
        this._openClaudeView('kb');
        this._markKbJobLaunched(`Researching: ${t}…`);
        let argv = ['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`,
            'learn', t, '--depth', depth === 'deep' ? 'deep' : 'quick', '--out', 'inbox', '--json'];
        if (academic) argv.push('--academic');
        run(argv, { timeoutS: 300, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._pollKbEmbedLog();
            if (r.ok) {
                kb.sub = 'inbox';
                this._pushAlert({ kind: 'kb-learn', icon: 'object-select-symbolic', color: SYS.green,
                    title: 'dev-kb', value: 'Research notes saved to inbox', ms: ALERT_MS });
            } else {
                this._pushAlert({ kind: 'kb-learn-err', icon: 'dialog-warning-symbolic', color: SYS.red,
                    title: 'dev-kb', value: 'Research failed (check Log)', ms: ALERT_MS });
            }
            this._loadKbState(true);
        });
    },

    _processKbRepo(target = 'all', customSteps = null) {
        let kb = this._claude.kb;
        if (kb.maintBusy)
            return;
        let stepKeys = Array.isArray(customSteps)
            ? customSteps
            : Object.entries(kb.processSteps).filter(([, on]) => on).map(([k]) => k);
        if (target === 'all' && !customSteps && (kb.processSteps.openwiki || kb.processSteps.analyze || kb.processSteps.extract || kb.processSteps.guide) && !kb.armedProcessAll) {
            kb.armedProcessAll = true;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedProcessAll = false;
        let maxRepos = target === 'all' ? (customSteps ? null : kb.batchLimit) : null;
        let args = buildProcessArgs(target, stepKeys, maxRepos);
        this._openClaudeView('kb');
        this._markKbJobLaunched(`Starting kb-maintain ${args.join(' ')}…`);
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, ...args],
            { timeoutS: 3600, procs: this._claude.procs }, (r) => {
                if (this._destroyed) return;
                kb.maintBusy = false;
                this._stopKbEmbedPoll();
                this._pollKbEmbedLog();
                if (!r.ok) {
                    this._pushAlert({ kind: 'kb-proc-err', icon: 'dialog-warning-symbolic', color: SYS.red,
                        title: 'dev-kb', value: 'Process failed (check Log)', ms: ALERT_MS });
                }
                this._loadKbState(true);
            });
    },

    _reindexKb() {
        run([`${HOME_DIR}/.local/bin/kb-reindex`, '--sync-repo-docs'], { timeoutS: 120, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            this._pushAlert({
                kind: 'kb-reidx-done',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: r.ok ? 'Index & repo-docs synced' : 'Reindex failed',
                ms: 3000,
            });
            this._loadKbState(true);
        });
    },

    _pushKb() {
        this._pushAlert({ kind: 'kb-push', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: 'Pushing dev-kb…', ms: 2500 });
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'push'], { timeoutS: 45, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            this._pushAlert({
                kind: 'kb-push-done',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: r.ok ? 'Pushed to GitHub' : 'Push failed',
                ms: ALERT_MS,
            });
            this._loadKbState(true);
        });
    },

    _resetKbCooldown() {
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'reset-cooldown'], { timeoutS: 10, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
    },

    _armCancelKbJob() {
        let kb = this._claude.kb;
        if (!kb.armedStopJob) {
            kb.armedStopJob = true;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedStopJob = false;
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'cancel'], { timeoutS: 10, procs: this._claude.procs }, () => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._loadKbState(true);
        });
    },

    _openKbSearch(query) {
        let q = String(query ?? '').trim();
        this._claude.kb.query = q;
        this._claude.kb.sub = 'search';
        this._claude.kb.mode = 'search';
        this._openClaudeView('kb');
        if (this._claudeUi?.kb?.entry)
            this._claudeUi.kb.entry.set_text(q);
        if (q)
            this._searchKbAgentic(q);
    },

    _searchKbAgentic(query) {
        let q = String(query ?? '').trim();
        if (!q)
            return;
        let kb = this._claude.kb;
        kb.sub = 'search';
        kb.query = q;
        kb.searching = true;
        kb.searchRes = null;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        run([`${HOME_DIR}/.local/bin/kb-ask`, '--agentic', '--json', q], { timeoutS: 90, procs: this._claude.procs }, (r) => {
            if (this._destroyed)
                return;
            // Always clear searching flag symmetrically, even when query changed!
            kb.searching = false;
            if (kb.query.trim() === q) {
                let parsed = r.ok
                    ? parseAskResponse(r.out)
                    : { answer: String(r.err || 'kb-ask failed.').slice(0, 220), provider: 'error', sources: [], steps: [] };
                kb.searchRes = { q, ...parsed };
            }
            if (this._activeTab === 'claude' && this._claudeView === 'kb') {
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            }
        });
    },

    _kbQuickCapture(bodyText) {
        let body = String(bodyText ?? '').trim();
        if (!body)
            return;
        // Routed through kb-maintain capture (sanitized, #type/@repo parsed, collision-safe, QMD updated)
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'capture', body], { timeoutS: 45, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            if (r.ok) {
                let redacted = [];
                try { redacted = JSON.parse(r.out || '{}').redacted || []; } catch (e) {}
                this._pushAlert({
                    kind: 'kb-cap',
                    icon: 'document-save-symbolic',
                    color: SYS.green,
                    title: 'dev-kb',
                    value: redacted.length ? `Saved (redacted: ${redacted.join(',')})` : 'Saved to inbox',
                    ms: ALERT_MS,
                });
                this._loadKbState(true);
            } else {
                this._pushAlert({ kind: 'kb-cap-err', icon: 'dialog-warning-symbolic', color: SYS.red,
                    title: 'dev-kb', value: 'Quick capture failed', ms: ALERT_MS });
            }
        });
    },

    _promoteKbDraft(fileName) {
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'promote', fileName], { timeoutS: 45, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            let val = r.ok ? 'Promoted & reviewed' : 'Promote failed';
            if (r.ok) {
                try {
                    const obj = JSON.parse(r.out || '{}');
                    if (obj.to) val = `→ ${obj.to}`;
                } catch (e) {}
            }
            this._pushAlert({
                kind: 'kb-promote',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: val,
                ms: ALERT_MS,
            });
            this._loadKbState(true);
        });
    },

    _runKbLint() {
        run([`${HOME_DIR}/.local/bin/kb-lint`], { timeoutS: 60, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            this._pushAlert({
                kind: 'kb-lint-done',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: r.ok ? 'Lint complete' : 'Lint failed',
                ms: 3000,
            });
            this._loadKbState(true);
        });
    },

    _stopKbEmbedPoll() {
        let kb = this._claude?.kb;
        if (kb?.embedTimer) {
            GLib.Source.remove(kb.embedTimer);
            kb.embedTimer = 0;
        }
    },

    _stopKbTasksPoll() {
        let kb = this._claude?.kb;
        if (kb?.tasksTimer) {
            GLib.Source.remove(kb.tasksTimer);
            kb.tasksTimer = 0;
        }
    },

    _pollKbTasksOnly() {
        let kb = this._claude?.kb;
        if (!kb || this._destroyed || !kb.state)
            return;
        let { cache } = this._kbPaths();
        read(`${cache}/tasks.json`, this._claude.cancellable).then((tasksRaw) => {
            if (this._destroyed || !this._claude?.kb?.state)
                return;
            let obj = {};
            try { obj = JSON.parse(tasksRaw || '{}'); } catch (e) { return; }
            let list = filterVisibleTasks(obj);
            let nextTasks = list.slice(0, 15);
            let nextActive = list.filter(t => t.status === 'active').length;
            if (taskSignature(nextTasks) !== taskSignature(kb.state.tasks) || nextActive !== kb.state.counts.activeTasks) {
                kb.state = {
                    ...kb.state,
                    counts: { ...kb.state.counts, activeTasks: nextActive },
                    tasks: nextTasks,
                };
                if (this._activeTab === 'claude' && this._claudeView === 'kb')
                    this._updateKbView(this._claudeUi?.kb);
            }
        }).catch(() => {});
    },

    _startKbTasksPoll() {
        let kb = this._claude?.kb;
        if (!kb || kb.tasksTimer)
            return;
        kb.tasksTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            if (this._destroyed || this._activeTab !== 'claude' || this._claudeView !== 'kb') {
                if (this._claude?.kb)
                    this._claude.kb.tasksTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollKbTasksOnly();
            return GLib.SOURCE_CONTINUE;
        });
    },

    _kbLogPath() {
        let { cache } = this._kbPaths();
        let j = `${cache}/logs/job-latest.log`;
        return GLib.file_test(j, GLib.FileTest.EXISTS) ? j : `${cache}/logs/embed-latest.log`;
    },

    _openKbEmbedLog() {
        let logPath = this._kbLogPath();
        if (!GLib.file_test(logPath, GLib.FileTest.EXISTS)) {
            this._pushAlert({ kind: 'kb-log', icon: 'dialog-information-symbolic', color: SYS.orange,
                title: 'dev-kb', value: 'No job log yet', ms: 2500 });
            return;
        }
        this._openTerminal(null, ['tail', '-f', '-n', '200', logPath], { hold: true });
    },

    _pollKbEmbedLog() {
        let { cache } = this._kbPaths();
        let logPath = this._kbLogPath();
        let statusPath = `${cache}/job-status.json`;
        read(statusPath, this._claude.cancellable).then((rawSt) => {
            if (this._destroyed || !this._claude?.kb)
                return;
            let kb = this._claude.kb;
            if (rawSt) {
                try {
                    let parsed = JSON.parse(rawSt);
                    if (parsed && typeof parsed === 'object') {
                        const startMs = Date.parse(parsed.started_at || '');
                        const isStaleFromPrevJob = kb.jobLaunchMs > 0
                            && Number.isFinite(startMs)
                            && startMs < (kb.jobLaunchMs - 1000)
                            && (Date.now() - kb.jobLaunchMs < 15000);
                        if (!isStaleFromPrevJob) {
                            kb.insights = { ...(kb.insights || {}), job: parsed };
                            if (parsed.running === false && kb.maintBusy) {
                                kb.maintBusy = false;
                                kb.jobLaunchMs = 0;
                                this._stopKbEmbedPoll();
                                this._loadKbState(true);
                            }
                        }
                    }
                } catch (e) {}
            }
            if (this._activeTab === 'claude' && this._claudeView === 'kb')
                this._updateKbView(this._claudeUi?.kb);
        }).catch(() => {});
        // Native async Gio.File read instead of spawning `tail -n 6` every 2s!
        read(logPath, this._claude.cancellable).then((rawLog) => {
            if (this._destroyed || !rawLog)
                return;
            let lines = rawLog.trim().split('\n').slice(-5);
            this._claude.kb.embedLog = lines.join('\n');
            if (this._activeTab === 'claude' && this._claudeView === 'kb')
                this._updateKbView(this._claudeUi?.kb);
        }).catch(() => {});
    },

    _startKbEmbedPoll(delayFirst = false) {
        this._stopKbEmbedPoll();
        if (!delayFirst)
            this._pollKbEmbedLog();
        this._claude.kb.embedTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayFirst ? 700 : 2000, () => {
            if (this._destroyed || !this._claude.kb.maintBusy) {
                if (this._claude?.kb)
                    this._claude.kb.embedTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollKbEmbedLog();
            if (delayFirst) {
                this._claude.kb.embedTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                    if (this._destroyed || !this._claude.kb.maintBusy) {
                        if (this._claude?.kb)
                            this._claude.kb.embedTimer = 0;
                        return GLib.SOURCE_REMOVE;
                    }
                    this._pollKbEmbedLog();
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    },

    _embedKb(target = 'all', force = false) {
        let kb = this._claude.kb;
        if (kb.maintBusy)
            return;
        this._markKbJobLaunched(`Starting kb-maintain embed ${target}${force ? ' --force' : ''}…`);
        let argv = ['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'embed', target];
        if (force) argv.push('--force');
        run(argv, { timeoutS: 3600, procs: this._claude.procs }, () => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._pollKbEmbedLog();
            this._loadKbState(true);
        });
    },

    _consolidateKb() {
        let kb = this._claude.kb;
        if (kb.maintBusy)
            return;
        this._markKbJobLaunched('Starting weekly consolidation…');
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'consolidate'],
            { timeoutS: 900, procs: this._claude.procs }, (r) => {
                if (this._destroyed) return;
                kb.maintBusy = false;
                this._stopKbEmbedPoll();
                this._pollKbEmbedLog();
                this._pushAlert({
                    kind: 'kb-consolidate-done',
                    icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                    color: r.ok ? SYS.green : SYS.red,
                    title: 'dev-kb',
                    value: r.ok ? 'Weekly consolidation complete' : 'Consolidation failed',
                    ms: ALERT_MS,
                });
                this._loadKbState(true);
            });
    },

    _syncKbRepo(repoArg = '') {
        let kb = this._claude.kb;
        let repo = String(repoArg || '').trim();
        if (!repo) {
            let typed = String(kb.query || '').trim();
            let known = extractRepoNames(kb.indexMd);
            if (typed && known.includes(typed))
                repo = typed;
            else if (kb.state?.tasks?.length)
                repo = String(kb.state.tasks.find(t => t.repo && known.includes(t.repo))?.repo || '');
        }
        if (!repo) {
            this._pushAlert({ kind: 'kb-sync', icon: 'dialog-information-symbolic', color: SYS.orange,
                title: 'dev-kb', value: 'Use: kb-sync <repo>', ms: 3500 });
            return;
        }
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'sync-repo', repo], { timeoutS: 180, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            this._pushAlert({
                kind: 'kb-sync-done',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: r.ok ? `Synced ${repo}` : `Sync failed: ${repo}`,
                ms: 3000,
            });
            this._loadKbState(true);
        });
    },

    _askKb(question) {
        let q = String(question ?? '').trim();
        if (!q)
            return;
        this._openKbSearch(q);
    },

    _clearKbArmTimer() {
        let kb = this._claude?.kb;
        if (kb?.armTimer) {
            GLib.Source.remove(kb.armTimer);
            kb.armTimer = 0;
        }
    },

    _armKbReset() {
        this._clearKbArmTimer();
        this._claude.kb.armTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_MS, () => {
            if (this._claude?.kb) {
                this._claude.kb.armTimer = 0;
                this._claude.kb.armedDiscard = null;
                this._claude.kb.armedQmd = false;
                this._claude.kb.armedProcessAll = false;
                this._claude.kb.armedStopJob = false;
            }
            if (!this._destroyed && this._activeTab === 'claude' && this._claudeView === 'kb')
                this._updateKbView(this._claudeUi?.kb);
            return GLib.SOURCE_REMOVE;
        });
    },

    _armRestartKbQmd() {
        let kb = this._claude.kb;
        if (!kb.armedQmd) {
            kb.armedQmd = true;
            kb.armedDiscard = null;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedQmd = false;
        this._restartKbQmd();
    },

    _restartKbQmd() {
        run(['systemctl', '--user', 'restart', 'qmd-mcp.service'], { timeoutS: 15, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
    },

    _discardKbDraft(fileName) {
        let kb = this._claude.kb;
        if (kb.armedDiscard !== fileName) {
            kb.armedDiscard = fileName;
            kb.armedQmd = false;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedDiscard = null;
        let { vault } = this._kbPaths();
        let f = Gio.File.new_for_path(`${vault}/inbox/${fileName}`);
        try {
            f.delete(null);
            run([`${HOME_DIR}/.local/bin/kb-reindex`], { timeoutS: 20, procs: this._claude.procs }, () => {
                if (!this._destroyed) this._loadKbState(true);
            });
        } catch (e) {
            logError('KB discard failed', e);
        }
    },

    _loadKbState(force = false) {
        let kb = this._claude.kb;
        if (!force && kb.state && Date.now() - kb.at < 15000)
            return;
        const seq = ++kb.loadSeq;
        kb.loading = true;
        let canc = this._claude.cancellable;
        let safeJson = (s) => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

        // Read config.env once so vault/cache paths are never hardcoded
        read(`${HOME_DIR}/.config/dev-kb/config.env`, canc).then((cfgRaw) => {
            const cfg = parseConfigEnv(cfgRaw);
            if (cfg.KB_VAULT) kb.vaultPath = cfg.KB_VAULT.replace(/^~/, HOME_DIR);
            if (cfg.KB_CACHE_DIR) kb.cachePath = cfg.KB_CACHE_DIR.replace(/^~/, HOME_DIR);
            let { vault, cache } = this._kbPaths();

            let checkMaintain = () => new Promise((resolve) => {
                run([`${HOME_DIR}/.local/bin/kb-maintain`, 'status', '--json'], { timeoutS: 15, procs: this._claude.procs }, (r) => {
                    if (!r.ok) { resolve(null); return; }
                    resolve(parseInsightsPayload(r.out));
                });
            });

            return Promise.all([
                read(`${cache}/tasks.json`, canc),
                read(`${vault}/_index.md`, canc),
                listMdDirAsync(`${vault}/inbox`, canc),
                read(`${vault}/.obsidian/plugins/obsidian-advanced-uri/manifest.json`, canc),
                checkMaintain(),
            ]).then(async ([tasksRaw, indexMd, inboxFiles, advManifest, statusPayload]) => {
                if (this._destroyed || seq !== kb.loadSeq)
                    return;
                // Read frontmatter headers of inbox drafts for human title + type + repo pills
                const metaMap = new Map();
                const topInbox = [...inboxFiles].sort().reverse().slice(0, 15);
                await Promise.all(topInbox.map(async (fn) => {
                    const raw = await read(`${vault}/inbox/${fn}`, canc);
                    metaMap.set(fn, parseInboxMeta(fn, (raw || '').slice(0, 900)));
                }));
                if (this._destroyed || seq !== kb.loadSeq)
                    return;
                kb.at = Date.now();
                kb.indexMd = indexMd || '';
                kb.inboxMeta = metaMap;
                kb.vec = statusPayload || kb.vec;
                kb.insights = statusPayload || kb.insights;
                const staleCnt = statusPayload?.lint?.stale ?? 0;
                const fakeLint = staleCnt > 0 ? `desatualizadas (stale):** ${staleCnt}` : '';
                const openQ = statusPayload?.counts?.questions ?? 0;
                kb.state = parseKbState({
                    tasksObj: safeJson(tasksRaw),
                    indexMd: kb.indexMd,
                    inboxFiles,
                    lintMd: fakeLint,
                    openQuestionsCount: openQ,
                    cooldownObj: statusPayload?.providers
                        ? {
                            claude: statusPayload.providers.claude?.ready ? 0 : Math.floor(Date.now() / 1000) + (statusPayload.providers.claude?.cooldown_min || 1) * 60,
                            agy: statusPayload.providers.agy?.ready ? 0 : Math.floor(Date.now() / 1000) + (statusPayload.providers.agy?.cooldown_min || 1) * 60,
                        }
                        : {},
                    qmdOk: Boolean(statusPayload?.qmd_ok),
                    qmdMemBytes: 0,
                    hasAdvancedUri: Boolean(advManifest),
                });
                if (this._activeTab === 'claude' && this._claudeView === 'kb') {
                    this._updateKbView(this._claudeUi?.kb);
                    this._resizeClaudeTab();
                }
            });
        }).catch(() => {}).finally(() => {
            if (seq === kb.loadSeq)
                kb.loading = false;
        });
    },

    _updateKbView(ui) {
        if (!ui || this._destroyed)
            return;
        let kb = this._claude.kb;
        let st = kb.state;
        const modeLabels = { search: 'Search/Ask', learn: 'Learn', note: '+ Note' };
        if (ui.modeBtn)
            ui.modeBtn.set_label(modeLabels[kb.mode] || 'Search/Ask');
        if (ui.statBtns) {
            for (let [tid, b] of Object.entries(ui.statBtns)) {
                if (tid === kb.sub) b.add_style_class_name('nn-kb-stat-active');
                else b.remove_style_class_name('nn-kb-stat-active');
            }
        }
        if (st) {
            let ins = kb.insights;
            let lintIssues = (ins?.lint?.broken || 0) + (ins?.lint?.stale || 0) + (ins?.lint?.orphans || 0) + (ins?.lint?.guides_issues || 0);
            let reposArr = ins?.repos || [];
            let analyzedCnt = reposArr.filter(r => r.has_analysis).length;
            let totalRepos = reposArr.length || ins?.counts?.repos || 0;
            for (let [k, lbl] of Object.entries(ui.kpis)) {
                if (k === 'stale') {
                    lbl.set_text(lintIssues > 0 ? String(lintIssues) : '✓');
                    lbl.set_style(`color: ${lintIssues > 0 ? SYS.orange : SYS.green};`);
                } else if (k === 'repos') {
                    lbl.set_text(totalRepos > 0 ? `${analyzedCnt}/${totalRepos}` : '0');
                    lbl.set_style(null);
                } else {
                    let cnt = st.counts[k] ?? 0;
                    lbl.set_text(String(cnt));
                    lbl.set_style(k === 'inbox' && cnt > 0 ? `color: ${accentHex()};` : null);
                }
            }
        }
        if (ui.clearBtn)
            ui.clearBtn.visible = Boolean(kb.searchRes || kb.query.trim());

        // Symmetric job reconciliation (respecting jobLaunchMs grace window)
        let job = kb.insights?.job || kb.vec?.embed || null;
        if (job && job.running === true) {
            if (!kb.maintBusy) {
                kb.maintBusy = true;
                kb.showEmbedLog = true;
                this._startKbEmbedPoll(false);
            }
        } else if (job && job.running === false && kb.maintBusy) {
            const startMs = Date.parse(job.started_at || '');
            const isOld = kb.jobLaunchMs > 0 && Number.isFinite(startMs) && startMs < (kb.jobLaunchMs - 1000) && (Date.now() - kb.jobLaunchMs < 15000);
            if (!isOld) {
                kb.maintBusy = false;
                kb.jobLaunchMs = 0;
                this._stopKbEmbedPoll();
            }
        }

        if (ui.stopJobBtn) {
            ui.stopJobBtn.visible = Boolean(kb.maintBusy);
            ui.stopJobBtn.set_label(kb.armedStopJob ? 'Confirm?' : 'Stop');
            if (kb.armedStopJob) {
                ui.stopJobBtn.remove_style_class_name('nn-btn-danger-ghost');
                ui.stopJobBtn.add_style_class_name('nn-btn-danger');
            } else {
                ui.stopJobBtn.remove_style_class_name('nn-btn-danger');
                ui.stopJobBtn.add_style_class_name('nn-btn-danger-ghost');
            }
        }
        if (ui.hideBtn) ui.hideBtn.visible = !kb.maintBusy;
        if (ui.toggleLinesBtn) ui.toggleLinesBtn.set_label(kb.jobExpanded ? 'Hide' : 'Lines');
        if (ui.embedLines) {
            ui.embedLines.visible = Boolean(kb.jobExpanded);
            if (kb.jobExpanded)
                ui.embedLines.set_text(kb.embedLog || job?.last_line || 'Waiting for log output…');
        }
        if (ui.embedBox) {
            let showBox = Boolean(kb.maintBusy || kb.showEmbedLog);
            let wasVis = ui.embedBox.visible;
            ui.embedBox.visible = showBox;
            if (showBox) {
                let pct = Number.isFinite(job?.progress) ? ` (${Math.round(job.progress * 100)}%)` : '';
                let labelTarget = `${job?.kind || 'job'}${job?.target ? ` ${job.target}` : ''}`;
                let titleTxt;
                let titleColor = 'rgba(255,255,255,0.88)';
                if (kb.maintBusy) {
                    titleTxt = `● ${labelTarget} · ${job?.phase || 'running'}${pct}`;
                    titleColor = accentHex();
                } else if (job?.ok === false) {
                    titleTxt = `✕ ${labelTarget} · failed`;
                    titleColor = SYS.red;
                } else {
                    titleTxt = `✓ ${labelTarget} · ${job?.last_line || 'done'}`;
                    titleColor = SYS.green;
                }
                ui.embedTitle?.set_text(titleTxt.slice(0, 62));
                ui.embedTitle?.set_style(`color: ${titleColor};`);
            }
            if (showBox !== wasVis)
                this._resizeClaudeTab();
        }

        let sig = JSON.stringify([
            kb.sub, kb.mode, kb.query, kb.at, kb.searching, kb.searchRes,
            kb.insights, kb.processSteps, kb.repoFilter, kb.batchLimit,
            kb.armedDiscard, kb.armedProcessAll, kb.armedQmd,
            kb.maintBusy, taskSignature(st?.tasks), st?.inbox,
        ]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        ui.list.destroy_all_children();

        if (!st) {
            ui.list.add_child(text('Loading dev-kb…', 'nook-card-meta'));
            return;
        }
        if (kb.sub === 'insights') {
            this._renderKbHealth(ui, kb, st);
        } else if (kb.sub === 'repos') {
            this._renderKbRepos(ui, kb);
        } else if (kb.sub === 'tasks') {
            this._renderKbTasks(ui, st);
        } else if (kb.sub === 'inbox') {
            this._renderKbInbox(ui, kb, st);
        } else {
            this._renderKbSearch(ui, kb);
        }
    },

    _renderKbHealth(ui, kb, st) {
        let ins = kb.insights || parseInsightsPayload({});
        let c = ins.counts;
        let l = ins.lint;
        let g = ins.git;
        let col = ins.collections;

        // Card 1: VAULT (with Guides moved here alongside Graph & Daily)
        let vCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'margin-bottom: 6px; spacing: 5px;' });
        let vHead = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
        vHead.add_child(text('VAULT', 'nook-card-eyebrow', { x_expand: true }));
        for (let [lbl, fn] of [['Graph', () => this._openKbGraph()], ['Daily', () => this._openKbDaily()], ['Guides', () => this._openKbGuides()]]) {
            let b = new St.Button({ style_class: 'nn-kb-stage', label: lbl, can_focus: true });
            b.connect('clicked', fn);
            vHead.add_child(b);
        }
        vCard.add_child(vHead);
        vCard.add_child(text(`${c.total || 0} notes · ${c.guides} guides · ${c.pitfalls} pitfalls · ${c.decisions} decisions · ${c.patterns} patterns`, 'nook-card-meta'));

        let issueRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
        let anyIssue = false;
        if (l.broken > 0) {
            anyIssue = true;
            let bb = new St.Button({ style_class: 'nn-kb-issue-chip', label: `Broken ${l.broken} ↗`, can_focus: true });
            bb.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, l.week ? `_reports/lint-${l.week}` : '_index')));
            issueRow.add_child(bb);
        }
        if (l.stale > 0) {
            anyIssue = true;
            let sb = new St.Button({ style_class: 'nn-kb-issue-chip', label: `Stale ${l.stale} ↗`, can_focus: true });
            sb.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, '_dashboards/05-stale-notes')));
            issueRow.add_child(sb);
        }
        if (l.orphans > 0) { anyIssue = true; issueRow.add_child(text(`Orphans ${l.orphans}`, 'nook-card-meta', { style: `color: ${SYS.orange};` })); }
        if (l.guides_issues > 0) { anyIssue = true; issueRow.add_child(text(`Guide issues ${l.guides_issues}`, 'nook-card-meta', { style: `color: ${SYS.orange};` })); }
        if (!anyIssue)
            issueRow.add_child(text('✓ Vault healthy · no broken or stale notes', 'nook-card-meta', { style: `color: ${SYS.green};` }));
        vCard.add_child(issueRow);

        let gRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
        gRow.add_child(text(`git ${g.branch || 'main'} · ${g.dirty} dirty · ${g.ahead} ahead`, 'nook-card-meta', { x_expand: true }));
        let pushB = new St.Button({
            style_class: (g.dirty > 0 || g.ahead > 0) ? 'nn-btn-primary' : 'nn-chip-subtle',
            label: 'Push KB', can_focus: true,
        });
        pushB.connect('clicked', () => this._pushKb());
        gRow.add_child(pushB);
        vCard.add_child(gRow);
        ui.list.add_child(vCard);

        // Card 2: ENGINE — decluttered to 2 canonical actions (Sync & Lint | Weekly Consolidate)
        let qCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'spacing: 5px;' });
        qCard.add_child(text('ENGINE', 'nook-card-eyebrow'));
        let qmdDot = st.qmd.ok ? '●' : '○';
        qCard.add_child(text(`${qmdDot} QMD · ${ins.vectors} vec${ins.pending > 0 ? ` (${ins.pending} pend)` : ' ✓'} · kb ${col.kb} · skills ${col.skills} · docs ${col.repo_docs}`, 'nook-card-meta', { style: `color: ${st.qmd.ok ? 'rgba(255,255,255,0.78)' : SYS.red};` }));

        let pRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
        pRow.add_child(text(formatProviderStatus(ins.providers), 'nook-card-meta', { x_expand: true }));
        if (!ins.providers.claude.ready || !ins.providers.agy.ready) {
            let cdB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Reset CD', can_focus: true });
            cdB.connect('clicked', () => this._resetKbCooldown());
            pRow.add_child(cdB);
        }
        let rqB = new St.Button({
            style_class: kb.armedQmd ? 'nn-btn-danger' : 'nn-btn-danger-ghost',
            label: kb.armedQmd ? 'Confirm?' : 'Restart QMD',
            can_focus: true,
        });
        rqB.connect('clicked', () => this._armRestartKbQmd());
        pRow.add_child(rqB);
        qCard.add_child(pRow);

        let actRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-top: 2px;' });
        let syncLintB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Sync & Lint', x_expand: true, can_focus: true });
        syncLintB.connect('clicked', () => this._processKbRepo('all', ['sync', 'embed', 'lint']));
        let weeklyB = new St.Button({ style_class: 'nn-chip-subtle', label: kb.maintBusy ? 'Working…' : 'Weekly Consolidate', x_expand: true, can_focus: true });
        weeklyB.connect('clicked', () => this._consolidateKb());
        actRow.add_child(syncLintB);
        actRow.add_child(weeklyB);
        qCard.add_child(actRow);
        ui.list.add_child(qCard);
    },

    _renderKbRepos(ui, kb) {
        let ins = kb.insights || parseInsightsPayload({});
        let allRepos = ins.repos || [];
        let analyzedCnt = allRepos.filter(r => r.has_analysis).length;
        let unanalyzedCnt = allRepos.length - analyzedCnt;

        let pCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'margin-bottom: 6px; spacing: 5px;' });
        let fRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 4px;' });
        fRow.add_child(text(`${analyzedCnt}/${allRepos.length} analyzed`, 'nook-card-meta', { x_expand: true }));
        for (let [fk, fl] of [['unanalyzed', `Unanalyzed (${unanalyzedCnt})`], ['all', `All (${allRepos.length})`], ['analyzed', `Analyzed (${analyzedCnt})`]]) {
            let fb = new St.Button({
                style_class: kb.repoFilter === fk ? 'nn-kb-stage nn-kb-stage-active' : 'nn-kb-stage',
                label: fl, can_focus: true,
            });
            fb.connect('clicked', () => {
                kb.repoFilter = fk;
                if (ui.scroll?.vadjustment) ui.scroll.vadjustment.value = 0;
                this._updateKbView(this._claudeUi?.kb);
            });
            fRow.add_child(fb);
        }
        pCard.add_child(fRow);

        let sRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 3px;' });
        for (let [sk, sl] of [['openwiki', 'OpenWiki'], ['sync', 'Sync'], ['analyze', 'Analyze'], ['extract', 'Extract'], ['guide', 'Guide'], ['embed', 'Embed'], ['lint', 'Lint']]) {
            let b = new St.Button({
                style_class: kb.processSteps[sk] ? 'nn-kb-stage nn-kb-stage-active' : 'nn-kb-stage',
                label: sl, x_expand: true, can_focus: true, style: 'padding: 0 5px;',
            });
            b.connect('clicked', () => {
                kb.processSteps[sk] = !kb.processSteps[sk];
                kb.armedProcessAll = false;
                this._updateKbView(this._claudeUi?.kb);
            });
            sRow.add_child(b);
        }
        pCard.add_child(sRow);

        let actRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
        let batchBtn = new St.Button({
            style_class: 'nn-chip-subtle',
            label: kb.batchLimit === 0 ? 'Batch: All ▾' : `Batch: ${kb.batchLimit} ▾`,
            can_focus: true,
        });
        batchBtn.connect('clicked', () => {
            let order = [5, 15, 0];
            kb.batchLimit = order[(order.indexOf(kb.batchLimit) + 1) % order.length];
            kb.armedProcessAll = false;
            this._updateKbView(this._claudeUi?.kb);
        });
        let usesLlm = Boolean(kb.processSteps.openwiki || kb.processSteps.analyze || kb.processSteps.extract || kb.processSteps.guide);
        let ctaLabel = kb.armedProcessAll ? 'Confirm?' : formatProcessButtonLabel(kb.processSteps, kb.batchLimit, unanalyzedCnt, allRepos.length);
        let procAllBtn = new St.Button({
            style_class: kb.armedProcessAll ? 'nn-btn-danger' : 'nn-btn-primary',
            label: ctaLabel, can_focus: true,
        });
        procAllBtn.connect('clicked', () => this._processKbRepo('all'));
        actRow.add_child(batchBtn);
        actRow.add_child(new St.Widget({ x_expand: true }));
        // Hide redundant Sync N button when selected stages are already non-LLM-only
        if (usesLlm) {
            let syncAllBtn = new St.Button({ style_class: 'nn-chip-subtle', label: `Sync ${allRepos.length || 'All'}`, can_focus: true });
            syncAllBtn.connect('clicked', () => this._processKbRepo('all', ['sync', 'embed', 'lint']));
            actRow.add_child(syncAllBtn);
        }
        actRow.add_child(procAllBtn);
        pCard.add_child(actRow);
        ui.list.add_child(pCard);

        let repos = filterAndSortRepos(allRepos, kb.repoFilter, kb.query);
        if (!repos.length) {
            ui.list.add_child(text('No matching repository hubs.', 'nook-card-meta'));
            return;
        }
        for (let r of repos) {
            let row = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true, style: 'spacing: 6px; padding: 5px 8px;' });
            row.add_child(text(r.has_analysis ? '●' : '○', 'nook-card-meta', {
                style: `color: ${r.has_analysis ? SYS.green : 'rgba(255,255,255,0.28)'};`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            let infoBtn = new St.Button({ x_expand: true, can_focus: true });
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true });
            col.add_child(text(r.name, 'nn-claude-name'));
            let meta = [r.domain || 'repo', `${r.docs_count || 0} docs`, r.has_openwiki ? 'openwiki' : null].filter(Boolean).join(' · ');
            col.add_child(text(meta, 'nook-card-meta'));
            infoBtn.set_child(col);
            // Flat vault layout: repos/<domain>/<name> (never repos/sead/<product>/<name>!)
            infoBtn.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, repoHubPath(r))));
            let procB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Process', can_focus: true });
            procB.connect('clicked', () => this._processKbRepo(r.name));
            let syncB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Sync', can_focus: true });
            syncB.connect('clicked', () => this._syncKbRepo(r.name));
            row.add_child(infoBtn);
            row.add_child(procB);
            row.add_child(syncB);
            ui.list.add_child(row);
        }
    },

    _renderKbTasks(ui, st) {
        let hdr = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 6px;' });
        hdr.add_child(text('AGENT TASKS', 'nook-card-eyebrow', { x_expand: true }));
        let openActB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Open Active', can_focus: true });
        openActB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, 'tasks/active')));
        let openArchB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Archive', can_focus: true });
        openArchB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `tasks/archive/${localYearMonth()}`)));
        hdr.add_child(openActB);
        hdr.add_child(openArchB);
        ui.list.add_child(hdr);

        if (!st.tasks.length) {
            ui.list.add_child(text('No agent tasks recorded yet.', 'nook-card-meta'));
            return;
        }
        const toneColor = (tone) => {
            if (tone === 'accent') return accentHex();
            if (tone === 'green') return SYS.green;
            if (tone === 'orange') return SYS.orange;
            if (tone === 'red') return SYS.red;
            return 'rgba(255,255,255,0.55)';
        };
        for (let rawT of st.tasks.slice(0, 12)) {
            let t = rawT.badge ? rawT : normalizeTask(rawT);
            let outer = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true, style: 'spacing: 6px; padding: 6px 8px; margin-bottom: 4px;' });
            let mainBtn = new St.Button({ x_expand: true, can_focus: true });
            let box = new St.BoxLayout({ ...VERTICAL, x_expand: true, style: 'spacing: 2px;' });
            let head = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
            head.add_child(text(`${t.badge.icon} ${t.badge.label}`, 'nn-claude-name', { style: `color: ${toneColor(t.badge.tone)};` }));
            head.add_child(text(`${t.repoLabel} (${t.agent})`, 'nn-claude-name', { x_expand: true }));
            head.add_child(text(`E:${t.editedCount} C:${t.commitCount}${t.errorCount ? ` !${t.errorCount}` : ''}`, 'nook-card-meta'));
            box.add_child(head);
            if (t.title)
                box.add_child(text(String(t.title).slice(0, 82), 'nook-card-meta'));
            if (t.status === 'active' && (t.currentStep || t.focus))
                box.add_child(text(`→ ${String(t.currentStep || t.focus).slice(0, 72)}`, 'nook-card-meta', { style: `color: ${accentHex()}; opacity: 0.85;` }));
            let extras = [];
            if (t.hasPlan) extras.push('Plan');
            if (t.artifactsCount > 0) extras.push(`${t.artifactsCount} art`);
            if (t.notesCount > 0) extras.push(`${t.notesCount} KB`);
            if (extras.length)
                box.add_child(text(extras.join(' · '), 'nook-card-meta', { style: 'opacity: 0.72;' }));
            mainBtn.set_child(box);
            // Click opens latest artifact (or tasks/active.md if none)
            const latestArt = Array.isArray(t.artifacts) && t.artifacts.length ? t.artifacts[t.artifacts.length - 1] : '';
            mainBtn.connect('clicked', () => {
                if (latestArt)
                    this._openObsidianUri(`file://${latestArt}`);
                else
                    this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, 'tasks/active'));
            });
            outer.add_child(mainBtn);
            outer.add_child(iconBtn('document-open-symbolic', 'nook-mini-btn',
                () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, 'tasks/active')), 'Open tasks/active.md'));
            ui.list.add_child(outer);
        }
    },

    _renderKbInbox(ui, kb, st) {
        if (!st.inbox.length) {
            ui.list.add_child(text('Inbox is clean!', 'nook-card-meta'));
            return;
        }
        for (let fn of st.inbox.slice(0, 12)) {
            const meta = kb.inboxMeta?.get(fn) || parseInboxMeta(fn, '');
            let row = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true, style: 'spacing: 6px; padding: 6px 8px; margin-bottom: 4px;' });
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style: 'spacing: 2px;' });
            col.add_child(text(String(meta.title).slice(0, 62), 'nn-claude-name'));
            let badges = [meta.type, meta.repo || meta.scope].filter(Boolean).join(' · ');
            col.add_child(text(badges || 'draft', 'nook-card-meta'));
            row.add_child(col);
            let openB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Open', can_focus: true });
            openB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `inbox/${fn}`)));
            let promB = new St.Button({ style_class: 'nn-btn-primary', label: 'Promote', can_focus: true });
            promB.connect('clicked', () => this._promoteKbDraft(fn));
            let armed = kb.armedDiscard === fn;
            let delB = new St.Button({
                style_class: armed ? 'nn-btn-danger' : 'nn-btn-danger-ghost',
                label: armed ? 'Confirm?' : '×',
                can_focus: true,
                accessible_name: 'Discard draft (click twice to confirm)',
            });
            delB.connect('clicked', () => this._discardKbDraft(fn));
            row.add_child(openB);
            row.add_child(promB);
            row.add_child(delB);
            ui.list.add_child(row);
        }
    },

    _renderKbSearch(ui, kb) {
        let trimmed = String(kb.query || '').trim();
        let sHdr = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 4px;' });
        sHdr.add_child(text('SEARCH / ASK', 'nook-card-eyebrow', { x_expand: true }));
        let sBack = new St.Button({ style_class: 'nn-kb-stage', label: '← Back', can_focus: true });
        sBack.connect('clicked', () => {
            kb.query = '';
            kb.searchRes = null;
            if (ui.entry) ui.entry.set_text('');
            kb.sub = kb.prevSub || 'insights';
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        sHdr.add_child(sBack);
        ui.list.add_child(sHdr);
        if (kb.searching) {
            ui.list.add_child(text('Asking dev-kb (Claude / AGY + QMD)…', 'nook-card-meta'));
        } else if (kb.searchRes && kb.searchRes.q === trimmed) {
            let res = kb.searchRes;
            let card = new St.BoxLayout({ style_class: 'nn-cc-card', ...VERTICAL, x_expand: true,
                style: 'padding: 6px 8px; margin-bottom: 6px; spacing: 4px;' });
            let head = new St.BoxLayout({ x_expand: true });
            head.add_child(text('Answer', 'nn-claude-name', { x_expand: true }));
            head.add_child(text(res.provider || 'agentic', 'nook-card-meta'));
            card.add_child(head);
            let ans = new St.Label({ text: res.answer, style_class: 'nook-card-meta' });
            ans.clutter_text.line_wrap = true;
            ans.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            card.add_child(ans);
            if (res.steps?.length) {
                let stTxt = text(`Trace: ${res.steps.slice(0, 3).join(' → ')}`, 'nook-card-meta');
                stTxt.opacity = 180;
                card.add_child(stTxt);
            }
            for (let src of (res.sources || []).slice(0, 5)) {
                let sBtn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
                    style: 'padding: 4px 6px; margin-top: 2px;' });
                let sBox = new St.BoxLayout({ ...VERTICAL, x_expand: true });
                let sHead = new St.BoxLayout({ x_expand: true });
                sHead.add_child(text(src.title, 'nn-claude-name', { x_expand: true }));
                sHead.add_child(text(src.collection || 'kb', 'nook-card-meta'));
                sBox.add_child(sHead);
                if (src.reason) sBox.add_child(text(src.reason, 'nook-card-meta'));
                sBtn.set_child(sBox);
                sBtn.connect('clicked', () => this._openObsidianUri(src.uri));
                card.add_child(sBtn);
            }
            ui.list.add_child(card);
        } else if (trimmed) {
            ui.list.add_child(text('Press Enter to run agentic Ask across dev-kb, skills & repo-docs', 'nook-card-meta'));
        }
        let hits = searchKbIndex(kb.indexMd, kb.query, 10);
        if (!hits.length) {
            if (!kb.searching && !(kb.searchRes && kb.searchRes.q === trimmed))
                ui.list.add_child(text('No matching index notes — press Enter to Ask.', 'nook-card-meta'));
            return;
        }
        if (kb.searchRes && kb.searchRes.q === trimmed)
            ui.list.add_child(text('Index matches', 'nook-card-eyebrow'));
        for (let h of hits) {
            let row = new St.Button({ style_class: 'nn-cc-card', x_expand: true, can_focus: true,
                style: 'padding: 6px 8px; margin-bottom: 4px;' });
            let box = new St.BoxLayout({ ...VERTICAL, x_expand: true });
            let head = new St.BoxLayout({ x_expand: true });
            head.add_child(text(h.title, 'nn-claude-name', { x_expand: true }));
            if (h.meta) head.add_child(text(h.meta, 'nook-card-meta'));
            box.add_child(head);
            if (h.summary) box.add_child(text(h.summary.slice(0, 72), 'nook-card-meta'));
            row.set_child(box);
            row.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, h.stem)));
            ui.list.add_child(row);
        }
    },
};

export function installKb(proto) {
    for (let [name, fn] of Object.entries(KbFeatures))
        proto[name] = fn;
}
