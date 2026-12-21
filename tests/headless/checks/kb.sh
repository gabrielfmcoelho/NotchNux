# KB view checks (sourced by tests/headless-smoke.sh --script). Run with --tabs claude.
# dev-kb is optional: with kb-maintain installed the view must load through the status
# contract (schema 1); without it the view must stay hidden.
nnx_eval "$NNX.collapse(), true" >/dev/null; sleep 1
nnx_eval "(() => { const n = $NNX; n.expand(); n._switchTab('claude'); n._openClaudeView('kb'); return true; })()" >/dev/null
if [ "$(nnx_eval "$NNX._kbAvailable()")" = true ]; then
    if nnx_wait "$NNX._claude.kb.state !== null && $NNX._claude.kb.insights?.schema === 1" 40; then
        echo "PASS kb-state-from-status"
    else
        nnx_fail kb-state-from-status 'no state from `kb-maintain status --json` after 40 s'
    fi
    nnx_check kb-view-open "$NNX._claudeView === 'kb'" true
    nnx_check kb-paths-from-status "(() => { const p = $NNX._claude.kb.paths; return [p.tasks_json, p.job_status_json, p.job_log].every(x => typeof x === 'string' && x.length > 0); })()" true
    nnx_check kb-inbox-entries "$NNX._claude.kb.state.inbox.every(d => typeof d.file === 'string' && typeof d.title === 'string')" true
    nnx_check kb-notes-for-search "$NNX._claude.kb.insights.notes.length > 0" true
    sleep 0.5
    nnx_shot tab-claude-kb
else
    nnx_check kb-view-hidden-without-dev-kb "$NNX._claudeView !== 'kb'" true
fi
