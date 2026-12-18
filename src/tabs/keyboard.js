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
import { parseCommand } from '../helpers/commands.js';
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
        // expand() shows and focuses the command bar when this is set.
        this._commandBarWanted = true;
        try {
            this.expand();
        } catch (e) {
            this._commandBarWanted = false;
            if (this._commandBar) this._commandBar.visible = false;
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

    // ---- Command bar ----------------------------------------------------

    _buildCommandBar() {
        this._commandBar = new St.BoxLayout({
            style_class: 'nook-command-bar', ...VERTICAL, x_expand: true, visible: false });
        this._commandEntry = new St.Entry({
            style_class: 'nook-command-entry', hint_text: 'Task, 25 (focus), =math, /command, or a tab',
            can_focus: true, x_expand: true });
        this._commandHint = new St.Label({ style_class: 'nook-command-hint', text: '' });
        this._commandList = new St.BoxLayout({ style_class: 'nook-command-list', ...VERTICAL, x_expand: true, visible: false });
        this._commandItems = [];
        this._commandIdx = 0;
        this._commandBar.add_child(this._commandEntry);
        this._commandBar.add_child(this._commandHint);
        this._commandBar.add_child(this._commandList);

        let text = this._commandEntry.clutter_text;
        text.connect('text-changed', () => this._updateCommandHint());
        text.connect('activate', () => this._submitCommand());
        // Connected before _makeTypable so Esc collapses (which releases the
        // grab) instead of only releasing it; EVENT_STOP skips _makeTypable's.
        text.connect('key-press-event', (a, ev) => {
            let sym = ev.get_key_symbol();
            if (sym === Clutter.KEY_Escape) {
                this.collapse();
                return Clutter.EVENT_STOP;
            }
            if (this._commandList?.visible && this._commandItems.length) {
                if (sym === Clutter.KEY_Down) {
                    this._commandIdx = (this._commandIdx + 1) % this._commandItems.length;
                    this._renderCommandList();
                    return Clutter.EVENT_STOP;
                }
                if (sym === Clutter.KEY_Up) {
                    this._commandIdx = (this._commandIdx - 1 + this._commandItems.length) % this._commandItems.length;
                    this._renderCommandList();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._makeTypable(this._commandEntry);
        return this._commandBar;
    },

    // Called from expand(): show the bar only for keyboard opens.
    _syncCommandBar() {
        if (!this._commandBar)
            return;
        let on = !!this._commandBarWanted;
        this._commandBar.visible = on;
        if (!on)
            return;
        this._commandEntry.set_text('');
        this._updateCommandHint();
        this._commandEntry.clutter_text.grab_key_focus();
    },

    _commandTabs() {
        return TAB_DEFS.filter(t => this._tabOrder.includes(t.id));
    },

    _updateCommandHint() {
        if (!this._commandHint)
            return;
        let cmd = parseCommand(this._commandEntry.get_text(), this._commandTabs());
        if ((cmd.kind === 'help' || cmd.kind === 'search') && cmd.matches?.length) {
            this._commandItems = cmd.matches.slice(0, 5);
            this._commandIdx = 0;
            this._commandHint.visible = false;
            this._commandList.visible = true;
            this._renderCommandList();
        } else {
            this._commandItems = [];
            this._commandIdx = 0;
            if (this._commandList) {
                this._commandList.visible = false;
                this._commandList.destroy_all_children();
            }
            this._commandHint.visible = true;
            this._commandHint.text = this._previewCommand(cmd);
        }
    },

    _renderCommandList() {
        let list = this._commandList;
        if (!list)
            return;
        list.destroy_all_children();
        this._commandItems.forEach((m, i) => {
            let active = i === this._commandIdx;
            let btn = new St.Button({
                style_class: active ? 'nook-command-item nook-command-item-active' : 'nook-command-item',
                can_focus: false,
                x_expand: true,
            });
            let row = new St.BoxLayout({ x_expand: true });
            let key = m.kind === 'tab' ? m.id : `/${m.id}`;
            let desc = m.kind === 'tab' ? `Open ${m.label}` : m.label;
            row.add_child(new St.Label({ text: key, style_class: 'nook-command-key', y_align: Clutter.ActorAlign.CENTER }));
            row.add_child(new St.Label({ text: desc, style_class: 'nook-command-desc', x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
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

    // Enter in the command entry.
    _submitCommand() {
        let cmd = null;
        if (this._commandList?.visible && this._commandItems[this._commandIdx]) {
            let m = this._commandItems[this._commandIdx];
            cmd = m.kind === 'tab' ? { kind: 'tab', id: m.id } : m;
        } else {
            cmd = parseCommand(this._commandEntry.get_text(), this._commandTabs());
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
            || (cmd.kind === 'action' && (cmd.action === 'dev-view' || cmd.action === 'claude-view' || cmd.action === 'tab'));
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
            case 'kb-lint':
                this._runKbLint?.();
                return true;
            case 'kb-embed':
                this._embedKb?.('all');
                return true;
            case 'kb-consolidate':
                this._consolidateKb?.();
                return true;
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
