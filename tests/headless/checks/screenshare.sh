# Screen-share indicator checks (sourced by tests/headless-smoke.sh --script).
# A fake handle stands in for a RemoteAccessHandle; it records stop() calls.
nnx_eval "$NNX.collapse(), true" >/dev/null; sleep 1
nnx_eval "(() => { const G = imports.gi.GObject;
  const H = G.registerClass({Signals: {stopped: {}}}, class FakeH extends G.Object {
    get is_recording() { return false; }
    stop() { this.stopCalls = (this.stopCalls || 0) + 1; this.emit('stopped'); } });
  globalThis.__fh = new H(); return true; })()" >/dev/null

nnx_check share-idle "$NNX._pillShare.visible" false
nnx_check share-before-after "(() => { const n = $NNX; const h = globalThis.__fh; const b = n._pillShare.visible; n._screenShare._onNewHandle(null, h); return [b, n._pillShare.visible]; })()" '[false,true]'
nnx_check share-icon "$NNX._pillShare.icon_name === 'screen-shared-symbolic'" true
sleep 1
nnx_shot pill-share 660 0 600 80

# showScreenShare off hides it, on brings it back
nnx_check share-flag-off "(() => { const n = $NNX; n._config.setFeatureEnabled('showScreenShare', false); n._updatePrivacyIndicators(); return n._pillShare.visible; })()" false
nnx_check share-flag-on "(() => { const n = $NNX; n._config.setFeatureEnabled('showScreenShare', true); n._updatePrivacyIndicators(); return n._pillShare.visible; })()" true

# Stop path: the peek's Stop action calls handle.stop() and the icon goes away
nnx_check peek-stop "(() => { const n = $NNX; n._showScreenSharePeek(); n._notifPeekActions.get_first_child().emit('clicked', 1); return [globalThis.__fh.stopCalls, n._pillShare.visible]; })()" '[1,false]'

# Tray tab: the Screenshot tile turns into a Stop tile while a share is alive
nnx_check tray-idle "(() => { const n = $NNX; n.expand(); n._switchTab('system'); const t = n._trayUi.tiles.shot; return [t.title.text, t.btn.has_style_class_name('nn-cc-tile-on')]; })()" '["Screenshot",false]'
nnx_check tray-live "(() => { const n = $NNX; const h = globalThis.__fh; h.stopCalls = 0; n._screenShare._onNewHandle(null, h); const t = n._trayUi.tiles.shot; return [t.title.text, t.btn.has_style_class_name('nn-cc-tile-on'), t.btn.accessible_name]; })()" '["Sharing",true,"Stop sharing"]'
sleep 1
nnx_shot tray-share
# A click stops the share (the notch stays open) and the tile goes back
nnx_check tray-stop "(() => { const n = $NNX; const t = n._trayUi.tiles.shot; t.btn.emit('clicked', 1); const r = [globalThis.__fh.stopCalls, t.title.text, n.isExpanded]; n.collapse(); return r; })()" '[1,"Screenshot",true]'

# GNOME's own screencast (the screenshot UI's property): the tile reads Recording, a click stops it
nnx_check tray-recording "(() => { const n = $NNX; n.expand(); n._switchTab('system'); Main.screenshotUI._setScreencastInProgress(true); const t = n._trayUi.tiles.shot; return [t.title.text, t.btn.accessible_name, n._pillShare.icon_name === 'media-record-symbolic']; })()" '["Recording","Stop recording",true]'
nnx_check tray-recording-stop "(() => { const n = $NNX; const t = n._trayUi.tiles.shot; t.btn.emit('clicked', 1); const r = [Main.screenshotUI.screencast_in_progress, t.title.text]; n.collapse(); return r; })()" '[false,"Screenshot"]'
