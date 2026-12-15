# outstanding-mcp

An MCP server that gives a Claude Code session a place to put the things it's waiting on you for, outside the chat transcript.

## Why

You give an agent one instruction, and a long turn of work follows: tool calls, subagent reports, notifications. Along the way it needs you for a few things: a decision, a question, a call it made provisionally. Each gets written into the transcript once, with its full context, and then disappears under hundreds of other messages. After that, the agent only points back at it with a "still waiting on you" list. The list is too short to act on, re-printed every few messages, and sometimes quietly loses items. To answer, you end up digging through the scrollback.

outstanding-mcp gives each of those things a home outside the transcript: an item with a name, a type, and a self-contained markdown description. The agent raises items, updates them in place, and resolves them once you've answered. You read the open ones in one place, all with their full context, and answer however you like, for example by dictating one reply that covers several. Anything new that comes out of your reply becomes a new item.

The items belong to one session. They survive a restart, but they don't follow you into other sessions. They're for working through one thread, not a record of decisions.

## How it works

- **One file per session:** `<session id>.outstanding.json`, beside the session's transcript in `~/.claude/projects/<project>/`.
- **Each item** has `id`, `name`, `description` (markdown), `type` (`blocking`: work is waiting on the answer; `provisional`: the agent went ahead with a choice you should confirm), `extra` (any JSON), `created`, `updated` and `status`. Resolved items stay in the file, so they can be recovered by hand, but are otherwise treated as deleted.
- **Tools:**
  - `raise`: create an item.
  - `update`: change an item in place.
  - `resolve`: mark it answered.
  - `list`: the open items, so the agent can match your answers to ids, for example after its context is compacted.
- **Instructions:** the server sends its usage instructions to every session that loads it, so agents know how to use it without a skill.
- **Finding the session:** the session can change while the server keeps running; `/clear` starts a new session but keeps the same MCP server process. So the server works out the session on every call:
  - **In a [Herdr](https://github.com/herdrdev/herdr-app) / herdr-core terminal:** it reads the terminal's `claude.session` label, which a SessionStart hook keeps current.
  - **Elsewhere:** it uses `CLAUDE_CODE_SESSION_ID` from its environment. That's right until a `/clear`.

## Install

Build it (needs a Rust toolchain):

```sh
git clone https://github.com/dgrijalva/outstanding-mcp && cd outstanding-mcp
cargo install --path .
```

Register it with Claude Code for all your projects:

```sh
claude mcp add --scope user outstanding -- ~/.cargo/bin/outstanding-mcp
```

Restart Claude Code. The tools appear as `mcp__outstanding__raise`, `…__update`, `…__resolve` and `…__list`.

## Use

Agents pick it up from the server's instructions. If your own CLAUDE.md has rules about how the agent reports back, adjust them so the two don't fight. For example, add something like this:

> Anything that needs my input (a decision, a question, a choice you made provisionally) goes in the `outstanding` tools, with its full context in the description. Don't restate open items in your final message; at most say how many are open.

To see the items:
- **Inline, in Claude Code:** the `outstanding-inline` plugin ([`claude-code/outstanding-inline/`](claude-code/outstanding-inline/)) draws each raised item as a box in the transcript, where the agent raised it: blocking or provisional, `#id`, the name and the markdown description. Updates and resolutions show as one dim line each. When Claude Code folds a run of calls into one line, that line stays and the questions are drawn under it. The full transcript (ctrl+o) keeps Claude Code's normal rows. Install it at a Claude Code prompt:

  ```
  /plugin install outstanding-inline --marketplace dgrijalva/outstanding-mcp
  ```

  or from a shell: `claude plugin install outstanding-inline --marketplace dgrijalva/outstanding-mcp`.
- **In Herdr:** the Questions panel in [`herdr/`](herdr/README.md) puts a "Questions (N)" button beside Files and Changes. It opens a panel of cards, with Approve / Dismiss buttons on provisional items and a Reply button on every item.
- **Anywhere else:** read the JSON file. Any viewer that watches the file will do.

Answer in ordinary messages. Referring to items by number works well ("on 3, go with the second option"). The agent resolves what you answered and leaves the rest open.

## Development

```sh
cargo test
```

[DESIGN.md](DESIGN.md) has the design and the reasoning behind it.

## License

MIT. See [LICENSE](LICENSE).
