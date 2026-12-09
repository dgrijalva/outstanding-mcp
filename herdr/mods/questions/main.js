import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, shared, hc } from "herdr";

// The Questions panel: the open items the focused tab's Claude Code session is
// waiting on, each with its full write-up. Opened from the "Questions (N)"
// button beside Files and Changes. The tab bar mod (its questions.js) loads the
// items and publishes them as shared("questions").
//
// Provisional items have Approve and Dismiss buttons. They don't touch the
// items file (the agent is its only writer): clicks collect for a couple of
// seconds after the last one, then go to the session's terminal as one
// message, and the agent resolves the items.

const SEND_AFTER_MS = 2500;

const ACTIONS = {
  approve: { label: "Approve", said: "approved: make this my decision, and record it as mine" },
  dismiss: { label: "Dismiss", said: "dismissed: fine as it is, but don't attribute it to me, and don't ask again" },
};

function message(choices) {
  const lines = choices.map((c) => `#${c.id} ${c.name}: ${ACTIONS[c.action].said}.`);
  return `[questions panel]\n${lines.join("\n")}`;
}

// The two orders the header's toggle switches between. The tab bar hands the
// items over in priority order.
const ORDERS = {
  priority: { label: "Priority", sort: (items) => items },
  recent: {
    label: "Recent",
    // Most recently raised or updated first.
    sort: (items) => [...items].sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated) || b.id - a.id),
  },
};

const ago = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export default class Questions extends View {
  init() {
    this.choices = new Map(); // item id -> { id, name, action, state: "pending" | "sent" | "failed" }
    this.round = 0;
    this.order = localStorage.getItem("order") === "recent" ? "recent" : "priority";
  }

  toggleOrder(cx) {
    this.order = this.order === "recent" ? "priority" : "recent";
    localStorage.setItem("order", this.order);
    cx.notify();
  }

  choose(item, action, terminal, cx) {
    this.choices.set(item.id, { id: item.id, name: item.name, action, state: "pending", terminal });
    const round = ++this.round;
    cx.spawn(async (cx) => {
      await cx.sleep(SEND_AFTER_MS);
      if (round !== this.round) return; // another click restarted the wait
      const batch = [...this.choices.values()].filter((c) => c.state === "pending");
      for (const to of new Set(batch.map((c) => c.terminal))) {
        const mine = batch.filter((c) => c.terminal === to);
        let ok = false;
        try { ok = (await hc(["send", to, message(mine)])).code === 0; } catch {}
        for (const c of mine) c.state = ok ? "sent" : "failed";
      }
      cx.notify();
    });
    cx.notify();
  }

  render() {
    const { session = null, terminal = null, items: given = [] } = shared("questions") ?? {};
    const items = ORDERS[this.order].sort(given);
    // Forget choices for items that are gone (resolved).
    for (const id of this.choices.keys()) if (!items.some((i) => i.id === id)) this.choices.delete(id);
    const t = theme(), bare = props()?.bare === true;
    const blocking = items.filter((i) => i.type === "blocking").length;

    const badge = (item) => item.type === "blocking"
      ? div().px(5).py(1).rounded(4).bg(t.blocked + "26").text_size(10).text_color(t.blocked).child("blocking")
      : div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child("provisional");

    const card = (item) => v_flex().id(`q-${item.id}`).gap(6).p(12).rounded(8).bg(t.surface).border_1()
      .border_color(item.type === "blocking" ? t.blocked + "66" : t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(11).text_color(t.dim).child(`#${item.id}`))
        .child(div().flex_1().min_w(0).font_semibold().child(item.name))
        .child(badge(item)))
      .child(div().text_size(12.5).child(TextView.markdown(`q-body-${item.id}`, item.description).selectable(true)))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().text_size(10.5).text_color(t.dim)
          .child(item.updated !== item.created ? `updated ${ago(item.updated)} · raised ${ago(item.created)}` : `raised ${ago(item.created)}`))
        .when(item.type === "provisional", (el) => el.child(actions(item))));

    // Approve is a solid button, Dismiss a quiet outlined one, so they don't read alike.
    const button = (item, action) => {
      const solid = action === "approve";
      return div().id(`q-${action}-${item.id}`).h(24).px(10).flex().items_center().rounded(6).text_size(11.5)
        .when(solid, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.85)))
        .when(!solid, (el) => el.border_1().border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .cursor_pointer()
        .on_click((_e, cx) => this.choose(item, action, terminal, cx))
        .child(ACTIONS[action].label);
    };
    const actions = (item) => {
      const c = this.choices.get(item.id);
      if (!c) return h_flex().gap(6).child(button(item, "dismiss")).child(button(item, "approve"));
      const what = c.action === "approve" ? "Approved" : "Dismissed";
      const state = c.state === "pending" ? "sending…" : c.state === "sent" ? "sent" : "couldn't send";
      return div().text_size(11).text_color(c.state === "failed" ? t.blocked : t.muted).child(`${what} · ${state}`);
    };

    const empty = (text) => div().p(14).text_size(12).text_color(t.dim).child(text);

    return v_flex().id("questions").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(!bare, (el) => el.border_b(1).border_color(t.border))
        .child(div().font_semibold().child("Questions"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${items.length} open`))
        .child(div().flex_1())
        .when(blocking > 0, (el) => el.child(div().text_size(11).text_color(t.blocked).child(`${blocking} blocking`)))
        // Shows the order in use; a click switches to the other.
        .child(div().id("q-order").h(22).px(8).flex().items_center().rounded(6).text_size(11)
          .border_1().border_color(t.border).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.toggleOrder(cx))
          .child(`Sort: ${ORDERS[this.order].label}`)))
      .child(!session
        ? empty("No session detected.")
        : items.length === 0
          ? empty("Nothing waiting on you.")
          : v_flex().id("questions-list").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(8).children(items.map(card)));
  }
}
