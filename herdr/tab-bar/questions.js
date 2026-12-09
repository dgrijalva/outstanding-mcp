// The open items a Claude Code session is waiting on the person for, as
// outstanding-mcp writes them: one JSON file per session,
// `<session>.outstanding.json`, beside the session's transcript in
// ~/.claude/projects/<project>/ on the machine the session runs on. Lives in
// the tab bar mod, which is always shown: it loads them for its Questions
// button and publishes them as shared("questions") = { session, terminal, items }
// for the Questions panel (mods/questions), which can't import this file.
//
// Nothing watches the file. outstanding-mcp bumps its terminal's
// `outstanding.rev` label after every change, and Herdr hands terminal labels
// to mods as live data, from this machine and from remote ones alike. A new
// session or a new rev re-reads the file.

import { focused, panes, terminals, readTextFile, exec } from "herdr";

const SESSION = "claude.session";
const REV = "outstanding.rev";

// The session to show, the terminal it runs in, and the machine (null for this
// one): the focused terminal's, else the first one in the focused tab. A
// Claude Code SessionStart hook keeps each terminal's claude.session label on
// its current session.
export function currentSession() {
  const f = focused();
  if (!f) return null;
  const all = terminals();
  const session = (address) => {
    const labels = address && all.find((t) => t.address === address)?.labels;
    if (!labels?.[SESSION]) return null;
    const machine = address.includes("/") ? address.slice(0, address.indexOf("/")) : null;
    return { session: labels[SESSION], terminal: address, machine, rev: labels[REV] ?? null };
  };
  const own = session(f.terminal);
  if (own) return own;
  for (const p of panes()) {
    if (p.tab !== f.tab) continue;
    const s = session(p.terminal);
    if (s) return s;
  }
  return null;
}

// The project folder holding the session's transcript, on its machine;
// cached once found.
const folders = new Map();
async function sessionFolder(session, machine) {
  const key = `${machine ?? ""}/${session}`;
  if (folders.has(key)) return folders.get(key);
  const find = 'for f in "$HOME"/.claude/projects/*/"$1".jsonl; do [ -e "$f" ] && dirname "$f"; break; done';
  try {
    const r = await exec("sh", ["-c", find, "sh", session], { on: machine });
    const folder = r.stdout.trim();
    if (r.code !== 0 || !folder) return null;
    folders.set(key, folder);
    return folder;
  } catch {
    return null;
  }
}

// Blocking first, then in the order raised.
const order = (a, b) => (a.type === "blocking" ? 0 : 1) - (b.type === "blocking" ? 0 : 1) || a.id - b.id;

// A session's open items, or [] when there's no file yet.
export async function loadItems(session, machine) {
  const folder = await sessionFolder(session, machine);
  if (!folder) return [];
  let text = null;
  try { text = await readTextFile(`${folder}/${session}.outstanding.json`, { on: machine }); } catch {}
  if (!text) return [];
  try {
    return (JSON.parse(text).items ?? []).filter((i) => i.status === "open").sort(order);
  } catch {
    return []; // unreadable; the next rev re-reads it
  }
}

// Keeps `view.items` (and `view.session`, `view.terminal`) on the current
// session's open items, calling `changed()` after each change. Call
// `track(view, cx, changed)` from render: it reloads when the session or its
// `outstanding.rev` label changes.
export function track(view, cx, changed) {
  const current = currentSession();
  const session = current?.session ?? null;
  view.terminal = current?.terminal ?? null;
  const key = current ? `${current.machine ?? ""}/${session}@${current.rev ?? ""}` : null;
  if (key === view.key) return;
  const sessionChanged = session !== view.session;
  view.key = key;
  view.session = session;
  if (sessionChanged) {
    view.items = [];
    changed();
  }
  if (!current) return;
  cx.spawn(async (cx) => {
    const items = await loadItems(session, current.machine);
    if (view.key !== key) return; // a newer session or rev is loading
    view.items = items;
    changed();
    cx.notify();
  });
}
