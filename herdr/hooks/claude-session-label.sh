#!/bin/sh
# Claude Code SessionStart hook: labels the herdr-core terminal this session
# runs in with `claude.session=<session id>`, so outstanding-mcp and the
# Questions panel can tell which session a terminal holds right now (the
# session changes on /clear, resume, compact and fork; the terminal doesn't).
# Outside herdr-core it does nothing, and it never fails the session.

[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
session=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["session_id"])' 2>/dev/null) || exit 0
[ -n "$session" ] || exit 0
hc label "$HC_TERMINAL_ID" "claude.session=$session" >/dev/null 2>&1 || true
exit 0
