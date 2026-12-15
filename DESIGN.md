# outstanding-mcp — design

## Problem

In a long agent session, a single instruction kicks off a lot of work: tool calls, subagent hand-backs, notifications. Along the way, things come up that need Dave: decisions, questions, calls the agent made provisionally. Each one is written into the transcript once, with its full context, and is then buried under hundreds of other messages.

After that the agent only points back at them, with a repeated "still waiting on you" bullet list. The bullets don't carry enough context to act on, so Dave has to wait for the turn to finish and dig through the scrollback to find the original write-ups.

Observed in session `78ded041-fd0c-41f2-8976-b578a831b563` (2026-12-08):
- After one dictated reply, the session produced 89 agent blocks and about 40 subagent notifications and hand-backs. Five separate "waiting on you" items were raised in that span.
- Each item got its full context once. After that it was re-listed as a one-line summary, up to five times.
- Some items silently dropped out of the re-lists: three "not discussed yet" topics, and an uncommitted test patch.

This is about the user experience within a single thread. It is not a long-term record of decisions; other tools already cover that.

## Shape

The agent records each item that needs Dave as a structured item outside the transcript. Herdr shows the open items in a side panel. Dave reads them, dictates one reply in normal text, and the agent resolves what he answered and raises anything new that comes out of the reply.

This is not Claude Code's built-in questions feature: no multiple choice, and nothing blocks. Dave's replies are ordinary messages.

## Items

Fields:

| Field | Meaning |
|---|---|
| `id` | Identifies the item. |
| `name` | Short name. |
| `description` | The main body, in markdown. Holds all the context needed to act on the item. |
| `type` | `blocking` or `provisional`. |
| `extra` | Any JSON, for attaching structured data. |
| `created` | Set automatically. |
| `updated` | Set automatically. |

Answered items are marked resolved, not deleted, so they can be recovered. A resolved item behaves exactly as if it had been deleted: it doesn't show in the panel, it isn't counted, and the agent doesn't see it. If something ever needs recovering, that means editing the file by hand.

## Storage

One JSON file per Claude Code session, next to that session's transcript (`~/.claude/projects/<project>/<session-id>.jsonl`). It is tied to the session: it survives a restart, but nothing carries it into other sessions.

## Agent tools

An MCP server written in Rust with rmcp.

Operations:
- **raise**: create an item.
- **update**: change an item in place when the situation changes, instead of raising a duplicate.
- **resolve**: mark an item resolved.
- **list**: return the open items, so the agent can match answers to ids and check what is still open (for example after context compaction).

The agent does not re-list open items in chat. The panel takes the place of the "still waiting on you" lists.

Subagents don't write to the file. The lead agent raises items.

## Finding the session

The MCP server has to know the session it belongs to, and that can change while the server keeps running. Testing showed that `/clear` gives the conversation a new session ID but keeps the same MCP server processes, which still have the old `CLAUDE_CODE_SESSION_ID` in their environment.

- **Inside herdr-core:** the server reads `HC_TERMINAL_ID` from its environment. The terminal doesn't change on `/clear`. On each call, the server reads that terminal's `claude.session` label (`hc get <terminal> --json`, under `labels`). The existing SessionStart hook `hcx hook session-start` keeps that label current on startup, resume, clear, compact and fork.
- **Outside herdr-core** (no `HC_TERMINAL_ID`): the server uses `CLAUDE_CODE_SESSION_ID` from its environment. That ID goes stale after `/clear`; this is accepted as an edge case.

Known weakness: any Claude process that inherits a terminal's `HC_TERMINAL_ID` writes to that terminal's label. A nested Claude started from inside an agent's shell can therefore relabel the outer terminal.

## Herdr panel

A "Questions (N)" button next to Files and Changes opens a side panel of the same kind, listing the open items. N counts all open items, blocking and provisional. The panel finds the file through the pane's session. Nothing watches the file: after every change, the server bumps an `outstanding.rev` label on its terminal, Herdr passes terminal labels to mods as live data (from remote machines too), and the panel re-reads the file when the label changes. This is what makes it work for sessions on remote machines.

### Sorting

A toggle in the panel's header switches between two orders (approved by Dave):
- **Priority:** blocking items first, then by id.
- **Recent:** by `updated`, newest first, so an item the agent just updated moves to the top; equal times fall back to the newest id first.

The button shows the order in use and switches to the other when clicked. The choice is one setting for the panel, remembered across restarts.

### Reacting from the panel

Provisional items have two buttons, **Approve** and **Dismiss**. Every item, blocking ones included, also has a **Reply** button for an answer in the user's own words (decided by Dave).

- **Approve:** the user accepts the choice as decided.
- **Dismiss:** the user has seen it and has no objection. The choice stands, but it isn't the user's decision, and it no longer needs one.

These are the generic meanings the server's instructions give agents. How a decision or an acknowledged choice gets recorded (for example, marked in a design doc) is up to each user's own instructions.

The buttons don't write the items file; the agent stays its only writer. Clicks are passed to the agent as a message in its terminal, with a debounce so a run of quick clicks goes as one message. The agent resolves the items and records the outcome where it captures decisions. outstanding-mcp doesn't record which button was pressed.

Details (approved by Dave):
- **Debounce:** 2.5 seconds after the last click, all pending clicks go to the session's terminal as one message, through `hc send`.
- **Message format:** a `[questions panel]` line, then one line per item: `#<id> <name>: approved: accept this as decided.` or `#<id> <name>: dismissed: acknowledged.` The server instructions tell agents what these mean (approved by Dave, replacing the earlier wording).
- **Look:** Approve is solid and Dismiss is outlined and muted, with Dismiss on the left and Approve on the right.
- **After a click:** the buttons are replaced by "Approved/Dismissed · sending…", then "sent" (or "couldn't send"). The card stays until the agent resolves the item. There's no undo.

#### Reply

Decided by Dave:
- **Reply** opens a text box on the card, with **Send** and **Cancel** buttons. Sending goes to the session's terminal the way the other buttons' clicks do, through `hc send`, with the user's text.
- **No debounce:** a reply goes out as soon as Send is pressed, as its own `[questions panel]` message. Approve and Dismiss keep their debounce.
- **Cmd+Enter** sends, like the Send button.
- **Server instructions** cover replies: a reply is the user's answer to act on, and doesn't by itself mean the item is resolved.

Agent choices approved by Dave:
- **Message format:** `#<id> <name>: replied:` on one line, then the reply's text below it, trimmed at the ends. An empty reply isn't sent.
- **The box:** multi-line, 3 rows growing to 10. A plain Enter is a new line. The placeholder reads "Reply… (⌘↩ to send)". No Escape to cancel.
- **After a reply:** the card shows "Replied · sending…", then "sent" (or "couldn't send"), and its buttons come back once it's sent, because the item may stay open.
- **Look:** Reply, Dismiss, Approve from left to right. Reply and Cancel are outlined like Dismiss, Send solid like Approve. The box opens below the card's footer, and the buttons hide while it's open.
- **No draft kept:** Cancel discards the text, and so does a failed send.
- **The instructions' wording:** `replied` (any item) is "the user's answer in their own words, in the lines that follow; act on it like any other message, and resolve the item only if the reply settles it." "Resolve each item it names" now applies only to approved and dismissed items.

## Sharing the Herdr pieces

The repo's `herdr/` folder holds only the new pieces, not modified built-ins, plus a README on wiring them in (decided by Dave). Within that:

- `AGENT:` `herdr/hooks/claude-session-label.sh` is a standalone SessionStart hook that sets the `claude.session` label, so the setup doesn't depend on a private tool.
- `AGENT:` `herdr/mods/questions/` and `herdr/tab-bar/questions.js` are copies of a live Herdr setup's files, not links. They can drift; changes are copied over by hand.
- `AGENT:` The README's wiring steps are written as one way to do it, for someone else's agent to adapt. They've only been run against one `tabs`-based setup.

## Choices made during the build, approved by Dave

- **File:** `<session-id>.outstanding.json` in the transcript's directory, holding `{ "items": [...] }`.
- **Ids:** items are numbered 1, 2, 3… per session file, and numbers are never reused.
- **Tool names:** `raise`, `update`, `resolve` and `list`.
- **Resolution:** a `status` field (`open` / `resolved`) on each item.
- **No `claude.session` label inside herdr-core:** the call returns an error.
- **No transcript for the session:** the call returns an error.
- **Server instructions:** the draft in `src/main.rs` is the starting point; change it if needed.
- **When no session is detected,** the Herdr button is hidden, and an already-open panel says "No session detected."
