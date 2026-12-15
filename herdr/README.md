# Herdr: the Questions panel

A side panel for [Herdr](https://github.com/herdrdev/herdr-app) that shows the open items outstanding-mcp is tracking for the Claude Code session in the focused tab. A "Questions (N)" button beside Files and Changes opens it.

- Each item is a card with its id, name, type and full markdown description. Blocking items come first.
- Provisional items have **Approve** and **Dismiss** buttons. Clicks are collected for 2.5 seconds after the last one, then sent to the session's terminal as one `[questions panel]` message (with `hc send`). The agent resolves the items; the panel never writes the items file.
- Every item has a **Reply** button. It opens a box for an answer in your own words; **Send** (or Cmd+Enter) sends it to the session's terminal straight away, as its own `[questions panel]` message.
- A toggle in the header switches the order between priority (blocking first, then by id) and recent (most recently raised or updated first). The choice is remembered.
- The button is hidden when the focused tab has no Claude Code session, unless the panel is open.

Herdr has no plugin system, so this isn't a package. Here are the new pieces (the panel mod, a loader for your tab bar, and a hook), plus what has to be wired up. How you wire them into your layout and tab bar is up to you. It's a fair job to hand to your own Claude: point it at this README and Herdr's `~/.config/herdr-app/AGENTS.md`. The steps below are one way to do it.

Tested against Herdr 0.1.21.

## What's here

| Path | What it is |
|---|---|
| `mods/questions/` | The panel mod. It only draws what the tab bar shares with it. |
| `tab-bar/questions.js` | The loader. It goes inside your tab bar mod, which always runs, so the button's count is right even while the panel is closed. Herdr doesn't let one mod import another's files, so it can't live in the panel. |
| `hooks/claude-session-label.sh` | A Claude Code SessionStart hook that labels the herdr-core terminal with its current session. Both outstanding-mcp and the panel read this label. |

## How the pieces find each other

1. Each time a Claude Code session starts, resumes, or is cleared, compacted or forked, the hook runs `hc label $HC_TERMINAL_ID claude.session=<session id>`.
2. outstanding-mcp reads that label on every tool call and writes `<session id>.outstanding.json` beside the session's transcript in `~/.claude/projects/<project>/`.
3. After every change to the file, outstanding-mcp bumps an `outstanding.rev` label on the same terminal.
4. The loader in the tab bar finds the focused terminal's `claude.session` label, and reads the file on that terminal's machine: on this one, or a remote one through `exec`/`readTextFile` with `on`. It reads it again whenever the session or `outstanding.rev` changes; Herdr passes terminal labels to mods as live data, remote ones included, so nothing watches the file. It publishes `shared("questions") = { session, terminal, items }`, with only the open items.
5. The panel draws `shared("questions")`. Its buttons `hc send` to `terminal`, which may be on another machine.

## Install

You need outstanding-mcp installed and registered first (see the [main README](../README.md)), and `python3` for the hook.

### 1. The SessionStart hook

Copy `hooks/claude-session-label.sh` somewhere permanent, make sure it's executable, and add it to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "^(startup|resume|clear|compact|fork)$",
        "hooks": [
          { "type": "command", "command": "/path/to/claude-session-label.sh", "timeout": 10 }
        ]
      }
    ]
  }
}
```

If you already have SessionStart hooks, add it to that list instead.

### 2. The panel mod

```sh
cp -R mods/questions ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/questions
```

### 3. A layout with the panel in it

Herdr's built-in layouts and mods get replaced on update, so work on copies:

```sh
herdr-app do layout.clone --name main --as my-main   # also switches to it
```

In `~/.config/herdr-app/layouts/my-main.json`, find the stack with `"id": "panel-body"` (it holds the `files` and `changes` blocks) and add a third child:

```json
{ "id": "questions", "type": "block", "content": { "mod": "questions" } }
```

The default layout passes `"props": { "bare": true }` to Files and Changes. Give Questions the same props if you want it to match them; the panel supports `bare`.

### 4. The button, in a copy of your tab bar mod

Find which mod your layout's tab bar uses. In the default layout that's `sheet-tabs`; in some it's `tabs`. Clone it, and point the layout's tab bar block at the clone:

```sh
herdr-app do mod.clone --name sheet-tabs --as my-tabs
```

Copy `tab-bar/questions.js` into `~/.config/herdr-app/mods/my-tabs/`, then make four edits to `my-tabs/main.js`:

```js
// 1. Imports: add checking and setShared to the "herdr" import if they're
//    missing, and import the loader.
import { /* …existing… */ checking, setShared } from "herdr";
import { track } from "./questions.js";

// 2. In init():
this.questions = { session: undefined, items: [] };

// 3. In render(cx) (add the cx parameter if it's missing), before building
//    the bar:
if (!checking()) track(this.questions, cx, () => setShared("questions", {
  session: this.questions.session ?? null,
  terminal: this.questions.terminal ?? null,
  items: this.questions.items,
}));

// 4. Next to the Files and Changes buttons, using the mod's own panelButton.
//    Hidden without a session, unless the panel is open, so it can still be
//    closed (panel and body are the layout's "panel" and "panel-body" nodes,
//    which the tab bar already looks up for Files and Changes):
.when(Boolean(this.questions.session) || (panel && !panel.hidden && body?.active === "questions"),
  el => el.child(panelButton("questions", `Questions (${this.questions.items.length})`, "mods/questions/questions.svg")))
```

Two more things to check in the tab bar:
- **`enabled`:** the tab bar reads which panels exist from `shared("workspace.panels") ?? ["files", "changes"]` and uses that list to remember the open panel per space. Add `"questions"` to it, so the panel is remembered like the others.
- **`sheet-tabs` only:** it works out the width of the panel buttons, to fit them next to the tabs (`panelWidths`, `iconWidths`). Add room for the Questions button there, or it may push into the tabs on narrow windows.

Then check it, and look:

```sh
herdr-app check ~/.config/herdr-app/mods/my-tabs
herdr-app status   # "errors" should be empty
```

## Notes

- **Remote machines:** a session on another machine works the same, as long as that machine has outstanding-mcp and the hook. Finding the session's folder there runs a small `sh` command on that machine.
- **Which session is shown:** the focused terminal's. If the focused terminal has no `claude.session` label, the panel uses the first terminal in the focused tab that has one.
- **Remembering the panel per tab:** Herdr's tab bars remember which side panel is open per space (`syncPanel`, keyed by the space id). Sessions belong to tabs, so a mix of agent and shell tabs means toggling the panel by hand. Keying `syncPanel` by the active tab's id (`space.tabs.find(t => t.active).id`) makes each tab remember its own panel. Files and Changes become per tab too.
- **Nested Claude sessions:** a Claude process started from inside another one's shell inherits `HC_TERMINAL_ID`, so its hook relabels the outer terminal.
