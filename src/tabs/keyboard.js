// Keyboard access: the global shortcut that opens and closes the notch.
//
// Methods mixed into the NotchNux actor, like tabs/dev.js.

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { logError } from '../helpers/log.js';
import { TAB_DEFS } from '../helpers/config.js';
import { parseCommand, suggestCommands } from '../helpers/commands.js';
import { VERTICAL } from '../helpers/compat.js';

// 0.1+0.2 -> 0.3, and never "-0".
function formatCalc(value) {
    let n = Number(Number(value).toPrecision(12));
    return String(Object.is(n, -0) ? 0 : n);
}

const KeyboardFeatures = {
    _initKeyboard() {
        this._settings = null;
        this._openedByKeyboard = false;
        this._keybindingAdded = false;
        // A manual install that skipped glib-compile-schemas has no compiled
        // schema: only the shortcut is lost, the extension still runs.
        try {
            this._settings = this.extension?.getSettings() ?? null;
        } catch (e) {
            logError('shortcut unavailable (settings schema not compiled?)', e);
            return;
        }
        if (!this._settings)
            return;
        try {
            // POPUP too: the notch's own grab runs in that mode, and the
            // shortcut must still close a notch the command bar is typing in.
            Main.wm.addKeybinding('toggle-notch', this._settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this._onShortcut());
            this._keybindingAdded = true;
        } catch (e) {
            logError('could not register the notch shortcut', e);
        }
    },

    _destroyKeyboard() {
        if (this._keybindingAdded) {
            this._keybindingAdded = false;
            try {
                Main.wm.removeKeybinding('toggle-notch');
            } catch (e) {
                logError('could not remove the notch shortcut', e);
            }
        }
        this._settings = null;
    },

    // The shortcut fired. Opening is allowed from the desktop and the
    // overview (which holds a modal of its own); a panel menu or dialog
    // (POPUP, SYSTEM_MODAL, ...) keeps the keyboard, so don't open over it.
    _onShortcut() {
        const canOpen = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        if (!this.isExpanded && !(Main.actionMode & canOpen))
            return;
        this._toggleFromKeyboard();
    },

    // Open when closed, close when open. Never reopens or stacks a second
    // modal grab: expand() is a no-op while open, collapse() while closed.
    _toggleFromKeyboard() {
        if (this._destroyed)
            return;
        if (this.isExpanded) {
            this.collapse();
            return;
        }
        // Dedicated Command Sheet owns its own virtual tab.
        this._commandBarWanted = true;
        if (this._activeTab && this._activeTab !== 'command' && this._activeTab !== 'launcher')
            this._lastTab = this._activeTab;
        this._activeTab = 'command';
        this._syncRail?.();
        try {
            this.expand();
        } catch (e) {
            this._commandBarWanted = false;
            throw e;
        }
        this._openedByKeyboard = true;
    },

    // ---- Dashboard keys -------------------------------------------------

    _focusIsTextField() {
        let f = global.stage.get_key_focus();
        return !!f && (f instanceof St.Entry || f instanceof Clutter.Text || !!this._typables?.has(f));
    },

    // Captured phase: arrows, Ctrl+N and Tab only (see _onDashboardEscape).
    _onDashboardKey(event) {
        if (!this.isExpanded)
            return Clutter.EVENT_PROPAGATE;
        let sym = event.get_key_symbol();
        let state = event.get_state();
        if ((state & Clutter.ModifierType.CONTROL_MASK) && sym >= Clutter.KEY_1 && sym <= Clutter.KEY_9) {
            let id = this._tabOrder[sym - Clutter.KEY_1];
            if (id)
                this._switchTab(id);
            return id ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        if ((sym === Clutter.KEY_Left || sym === Clutter.KEY_Right) && !this._focusIsTextField()) {
            this._switchTabRelative(sym === Clutter.KEY_Left ? -1 : 1);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            if (this._activeTab === 'command' && this._focusIsTextField())
                return Clutter.EVENT_PROPAGATE;
            let back = sym === Clutter.KEY_ISO_Left_Tab || (state & Clutter.ModifierType.SHIFT_MASK);
            let from = global.stage.get_key_focus();
            if (!from || !this._isDescendant(from))
                from = null;
            this.navigate_focus(from,
                back ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    },

    // Bubble phase: an Esc no field or overlay handled. In an open note it
    // goes back to the board, in a Calendar event sheet it closes the sheet;
    // anywhere else it closes the notch.
    _onDashboardEscape(event) {
        if (!this.isExpanded || event.get_key_symbol() !== Clutter.KEY_Escape)
            return Clutter.EVENT_PROPAGATE;
        if (this._notesEscape())
            return Clutter.EVENT_STOP;
        if (this._calendarEscape())
            return Clutter.EVENT_STOP;
        this.collapse();
        return Clutter.EVENT_STOP;
    },

    // ---- Dedicated Command Sheet ----------------------------------------

    _toggleCommandSheet() {
        if (this.isExpanded && this._activeTab === 'command') {
            this._switchTab(this._lastTab || this._tabOrder[0]);
            return;
        }
        this._commandBarWanted = true;
        if (!this.isExpanded) {
            if (this._activeTab && this._activeTab !== 'command' && this._activeTab !== 'launcher')
                this._lastTab = this._activeTab;
            this._activeTab = 'command';
            this._syncRail?.();
            this.expand();
            this._openedByKeyboard = true;
            return;
        }
        this._switchTab('command');
    },

    _renderCommandTab() {
        let sheet = new St.BoxLayout({ style_class: 'notchnux-panel nook-command-sheet', ...VERTICAL, x_expand: true });
        let entry = new St.Entry({
            style_class: 'nook-input',
            hint_text: 'Search commands, jump to tab, =math, 25m, or ?? ask dev-kb…',
            can_focus: true,
            x_expand: true,
        });
        let scroll = new St.ScrollView({ style_class: 'nn-claude-scroll', x_expand: true });
        scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        scroll.set_overlay_scrollbars(true);
        let list = new St.BoxLayout({ style_class: 'nook-command-list', ...VERTICAL, x_expand: true });
        scroll.set_child(list);
        let footer = new St.Label({
            style_class: 'nook-command-footer',
            text: '↑↓ / Ctrl+N,P Move  ·  ↵ Run  ·  Tab Complete  ·  Esc Clear/Close  ·  = Math  ·  ?? Ask',
        });

        sheet.add_child(entry);
        sheet.add_child(scroll);
        sheet.add_child(footer);

        this._commandItems = [];
        this._commandIdx = 0;
        this._commandUi = { entry, list, scroll, footer };
        this._commandEntry = entry;
        this._commandList = list;

        let text = entry.clutter_text;
        text.connect('text-changed', () => this._updateCommandSheet());
        text.connect('activate', () => this._submitCommand());
        // Connected before _makeTypable so Tab and two-stage Esc stay in the sheet.
        text.connect('key-press-event', (a, ev) => {
            let sym = ev.get_key_symbol();
            let state = ev.get_state();
            let ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
            if (sym === Clutter.KEY_Escape) {
                if (entry.get_text().length > 0) {
                    entry.set_text('');
                    this._commandIdx = 0;
                    this._updateCommandSheet();
                    return Clutter.EVENT_STOP;
                }
                this.collapse();
                return Clutter.EVENT_STOP;
            }
            if (this._commandItems.length) {
                if (sym === Clutter.KEY_Down || (ctrl && (sym === Clutter.KEY_n || sym === Clutter.KEY_N))) {
                    this._commandIdx = (this._commandIdx + 1) % this._commandItems.length;
                    this._renderCommandList();
                    return Clutter.EVENT_STOP;
                }
                if (sym === Clutter.KEY_Up || (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P))) {
                    this._commandIdx = (this._commandIdx - 1 + this._commandItems.length) % this._commandItems.length;
                    this._renderCommandList();
                    return Clutter.EVENT_STOP;
                }
                if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
                    let cur = this._commandItems[this._commandIdx];
                    if (cur) {
                        let fill = cur.prefill ?? (cur.kind === 'tab' ? cur.id : (cur.key ? `${cur.key}` : ''));
                        if (fill) {
                            entry.set_text(fill);
                            entry.clutter_text.set_cursor_position(-1);
                            this._updateCommandSheet();
                        }
                    }
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._makeTypable(entry);
        this._mount(sheet);
        this._updateCommandSheet();
        entry.clutter_text.grab_key_focus();
    },

    _focusCommandSheet() {
        let ui = this._commandUi;
        if (!ui)
            return;
        ui.entry.set_text('');
        this._commandIdx = 0;
        this._updateCommandSheet();
        ui.entry.clutter_text.grab_key_focus();
        if (this.isExpanded && !this._isExpanding && !this._presenting)
            this._resizeToContent?.();
    },

    _commandTabs() {
        return TAB_DEFS.filter(t => this._tabOrder.includes(t.id));
    },

    _updateCommandSheet() {
        let ui = this._commandUi;
        if (!ui)
            return;
        let items = suggestCommands(ui.entry.get_text(), this._commandTabs());
        this._commandItems = items;
        if (this._commandIdx >= items.length)
            this._commandIdx = 0;
        this._renderCommandList();
        if (this.isExpanded && !this._isExpanding && !this._presenting)
            this._resizeToContent?.();
    },

    _renderCommandList() {
        let list = this._commandList;
        if (!list)
            return;
        list.destroy_all_children();
        if (!this._commandItems.length) {
            list.add_child(new St.Label({ text: 'No matching commands.', style_class: 'nook-command-hint' }));
            return;
        }
        let lastGroup = '';
        this._commandItems.forEach((m, i) => {
            if (m.group && m.group !== lastGroup) {
                lastGroup = m.group;
                list.add_child(new St.Label({ text: m.group.toUpperCase(), style_class: 'nook-command-group' }));
            }
            let active = i === this._commandIdx;
            let btn = new St.Button({
                style_class: active ? 'nook-command-item nook-command-item-active' : 'nook-command-item',
                can_focus: false,
                x_expand: true,
            });
            let row = new St.BoxLayout({ x_expand: true });
            let key = m.key ?? (m.kind === 'tab' ? m.id : `/${m.id}`);
            let col = new St.BoxLayout({ ...VERTICAL, x_expand: true });
            col.add_child(new St.Label({ text: m.label, style_class: 'nook-command-desc' }));
            if (m.desc)
                col.add_child(new St.Label({ text: m.desc, style_class: 'nook-command-sub' }));
            row.add_child(col);
            row.add_child(new St.Label({ text: key, style_class: 'nook-command-key', y_align: Clutter.ActorAlign.CENTER }));
            btn.set_child(row);
            btn.connect('clicked', () => {
                this._commandIdx = i;
                this._submitCommand();
            });
            list.add_child(btn);
        });
    },

    _previewCommand(cmd) {
        switch (cmd.kind) {
        case 'task': return `Add task '${cmd.text}'${cmd.starred ? ' \u2605' : ''}`;
        case 'focus': return `Start ${cmd.minutes} min focus`;
        case 'calc': return cmd.error ? cmd.error : `= ${formatCalc(cmd.value)} \u2014 Enter copies`;
        case 'kb-capture': return `Save to dev-kb inbox: ${cmd.text}`;
        case 'kb-search': return `Agentic KB search: ${cmd.query}`;
        case 'kb-ask': return `Ask dev-kb: ${cmd.question}`;
        case 'kb-sync-repo': return `Sync repo docs to QMD: ${cmd.repo}`;
        case 'kb-process': return `Process repo passthrough: ${cmd.repo}`;
        case 'kb-learn': return `Research & document: ${cmd.topic}`;
        case 'kb-guide': return `Generate How-To guide: ${cmd.topic}`;
        case 'tab': return `Open ${this._tabs[cmd.id]?.label ?? cmd.id}`;
        case 'action': return cmd.label;
        case 'help': return '/bal · /perf · /maint · /prune · /tokens · /reinstall · /vpn · /lock';
        case 'search': {
            if (!cmd.matches.length) return `No command matches '${cmd.query}'`;
            let first = cmd.matches[0];
            let head = first.kind === 'tab' ? `Open ${first.label}` : first.label;
            let rest = cmd.matches.slice(1, 4).map(m => m.kind === 'tab' ? m.id : `/${m.id}`).join(', ');
            return rest ? `${head}  (${rest})` : head;
        }
        case 'note': return `Add note '${cmd.text}'`;
        default: return '';
        }
    },

    // Enter in the command sheet entry.
    _submitCommand() {
        let picked = this._commandItems?.[this._commandIdx] ?? null;
        if (picked?.kind === 'template' && this._commandEntry) {
            this._commandEntry.set_text(picked.prefill || '');
            this._commandEntry.clutter_text.set_cursor_position(-1);
            this._updateCommandSheet();
            return;
        }
        let cmd = null;
        if (picked?.kind === 'preview')
            cmd = picked.cmd;
        else if (picked)
            cmd = picked.kind === 'tab' ? { kind: 'tab', id: picked.id } : picked;
        else {
            cmd = parseCommand(this._commandEntry?.get_text() ?? '', this._commandTabs());
            if (cmd.kind === 'search' && cmd.matches.length)
                cmd = cmd.matches[0].kind === 'tab' ? { kind: 'tab', id: cmd.matches[0].id } : cmd.matches[0];
        }
        let handled = false;
        try {
            handled = this._runCommand(cmd);
        } catch (e) {
            logError('command failed', e);
        }
        let staysOpen = cmd.kind === 'calc' || cmd.kind === 'tab' || cmd.kind === 'kb-search' || cmd.kind === 'kb-ask'
            || (cmd.kind === 'action' && (cmd.action === 'dev-view' || cmd.action === 'claude-view' || cmd.action === 'kb-sub' || cmd.action === 'tab'));
        if (handled && !staysOpen)
            this.collapse();
    },

    // true = handled. Calc stays open (result copied); a tab command opens
    // that tab and stays open; everything else lets _submitCommand close.
    _runCommand(cmd) {
        switch (cmd.kind) {
        case 'task':
            this._taskAddOrigin = 'command';
            this._taskSource.add((cmd.starred ? '!' : '') + cmd.text);
            return true;
        case 'focus':
            this._prod.setFocusMinutes(cmd.minutes);
            this._prod.startFocus();
            return true;
        case 'note': {
            try {
                this._prod.addNote(cmd.text);
            } catch (e) {
                if (e.message !== 'TooManyNotes')
                    throw e;
                Main.notify('NotchNux', 'Too many notes (50). Delete one first.');
            }
            return true;
        }
        case 'kb-capture':
            this._kbQuickCapture?.(cmd.text);
            return true;
        case 'kb-search':
            this._openKbSearch?.(cmd.query);
            return true;
        case 'kb-ask':
            this._askKb?.(cmd.question);
            return true;
        case 'kb-sync-repo':
            this._syncKbRepo?.(cmd.repo);
            return true;
        case 'kb-process':
            this._processKbRepo?.(cmd.repo);
            return true;
        case 'kb-learn':
            this._learnKbTopic?.(cmd.topic, cmd.academic, cmd.depth);
            return true;
        case 'kb-guide':
            this._generateKbGuide?.(cmd.topic);
            return true;
        case 'tab':
            this._switchTab(cmd.id);
            return true;
        case 'action':
            switch (cmd.action) {
            case 'power':
                this._setPowerProfile?.(cmd.value);
                return true;
            case 'reinstall':
                this._reinstallNotchNux?.();
                return true;
            case 'dev-view':
                this._openDevView?.(cmd.value);
                return true;
            case 'maint-run':
                this._runMaintRoutine?.(cmd.value);
                return true;
            case 'claude-view':
                this._openClaudeView?.(cmd.value);
                return true;
            case 'kb-graph':
                this._openKbGraph?.();
                return true;
            case 'kb-guides':
                this._openKbGuides?.();
                return true;
            case 'kb-lint':
                this._runKbLint?.();
                return true;
            case 'kb-embed':
                this._embedKb?.('all');
                return true;
            case 'kb-process-all':
                this._processKbRepo?.('all');
                return true;
            case 'kb-sub':
                this._openKbSub?.(cmd.value);
                return true;
            case 'kb-push':
                this._pushKb?.();
                return true;
            case 'kb-reindex':
                this._reindexKb?.();
                return true;
            case 'kb-sync-all':
                this._syncKb?.();
                return true;
            case 'kb-consolidate-stale':
                this._consolidateKb?.('stale');
                return true;
            case 'kb-consolidate-daily':
                this._consolidateKb?.('daily');
                return true;
            case 'kb-consolidate':
                this._consolidateKb?.('weekly');
                return true;
            case 'tab':
                this._switchTab(cmd.value);
                return true;
            case 'vpn-toggle':
                this._toggleVpnRow?.();
                return true;
            case 'system-action':
                this._systemActions?.activateAction(cmd.value);
                return true;
            default:
                return false;
            }
        case 'calc':
            if (cmd.error)
                return false;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, formatCalc(cmd.value));
            return true;
        default:
            return false;
        }
    },
};

export function installKeyboard(proto) {
    for (let [name, fn] of Object.entries(KeyboardFeatures))
        proto[name] = fn;
}
