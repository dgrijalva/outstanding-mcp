// The open items a Claude Code session is waiting on the person for, as
// outstanding-mcp writes them: one JSON file per
// session, `<session>.outstanding.json`, beside the session's transcript in
// ~/.claude/projects/<project>/. Lives in the tab bar mod, which is always
// shown: it loads them for its Questions button and publishes them as shared("questions") = { session, terminal, items }
// for the Questions panel (mods/questions), which can't import this file.

import { focused, panes, terminals, home, readTextFile, watchFolder } from "herdr";
import * as fs from "fs/promises";

const LABEL = "claude.session";

// The session to show, and the terminal it runs in: the focused terminal's,
// else the first one in the focused tab. A Claude Code SessionStart hook keeps
// each terminal's claude.session label on its current session. Local terminals
// only: the file is read here.
export function currentSession() {
  const f = focused();
  if (!f) return null;
  const all = terminals();
  const session = (address) => {
    if (!address || address.includes("/")) return null;
    const s = all.find((t) => t.address === address)?.labels?.[LABEL];
    return s ? { session: s, terminal: address } : null;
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

const projectsDir = () => `${home()}/.claude/projects`;

// The project folder holding the session's transcript; cached once found.
const folders = new Map();
async function sessionFolder(session) {
  if (folders.has(session)) return folders.get(session);
  const root = projectsDir();
  let names = [];
  try { names = await fs.readdir(root); } catch { return null; }
  for (const name of names) {
    if (await fs.exists(`${root}/${name}/${session}.jsonl`).catch(() => false)) {
      folders.set(session, `${root}/${name}`);
      return folders.get(session);
    }
  }
  return null;
}

// Blocking first, then in the order raised.
const order = (a, b) => (a.type === "blocking" ? 0 : 1) - (b.type === "blocking" ? 0 : 1) || a.id - b.id;

// { folder, items } for a session: its open items, or [] when there's no file yet.
export async function loadItems(session) {
  const folder = await sessionFolder(session);
  if (!folder) return { folder: null, items: [] };
  let text = null;
  try { text = await readTextFile(`${folder}/${session}.outstanding.json`); } catch {}
  if (!text) return { folder, items: [] };
  try {
    const items = (JSON.parse(text).items ?? []).filter((i) => i.status === "open");
    return { folder, items: items.sort(order) };
  } catch {
    return { folder, items: [] }; // a write in progress; the next change reloads
  }
}

// Keeps `view.items` (and `view.session`, `view.terminal`) on the current session's open items,
// calling `changed()` after each change. Call `track(view, cx, changed)` from
// render; it reloads when the session changes, and watches the session's
// folder for changes to the file.
export function track(view, cx, changed) {
  const current = currentSession();
  const session = current?.session ?? null;
  view.terminal = current?.terminal ?? null;
  if (session === view.session) return;
  view.session = session;
  view.items = [];
  view.watch?.cancel();
  view.watch = null;
  changed();
  if (!session) return;
  cx.spawn(async (cx) => {
    for (;;) {
      const { folder, items } = await loadItems(session);
      if (view.session !== session) return;
      view.items = items;
      changed();
      cx.notify();
      if (!folder) return;
      // The folder also holds transcripts, which change on every message;
      // reloading a small JSON file on each of those is cheap.
      view.watch = watchFolder(folder);
      const paths = await view.watch;
      if (view.session !== session) return;
      if (paths.length === 0) await cx.sleep(1000); // cancelled or reclaimed: reload anyway
    }
  });
}
