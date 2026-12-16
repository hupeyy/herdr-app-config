// Review: what waits on Alex in the review queues, by kind (PR reviews from `hx review`, QA proofs
// from `hx proof`, ticket drafts and due follow-ups from `hx ticket`). The tab bar's Review button shows the sum; this panel shows the split and the
// items. Alex answers in Developer tools, which a click opens at that kind's page.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { home, theme, watchFolder, readTextFile, checking, shared, setShared, openOverlay } from "herdr";
import { KINDS, pending, total, inRoot, countByRoot } from "./queue.js";

const SAMPLE = {
  reviews: pending([
    '{"ev":"add","id":"R-1","prs":[{"repo":"RP_25","number":1459}],"result":"1 business, 1 technical","asker":{"name":"Pikachu"},"at":"2026-12-10T10:00:00Z"}',
    '{"ev":"add","id":"R-2","prs":[{"repo":"db-refresh","number":22}],"result":"clean","asker":{"name":"Eevee"},"at":"2026-12-10T10:05:00Z"}',
  ].join("\n")),
  proofs: pending('{"ev":"add","id":"P-1","ticket":"RPT-1","note":"The saved filter shows after reload","asker":{"name":"Eevee"},"at":"2026-12-10T10:00:00Z"}'),
  tickets: [{ id: "T-5", title: "Tell WorkOS when PUT /users changes active status", asker: "Eevee", at: "2026-12-10T10:00:00Z", due: "RP_25_Backend#1824 merged" }],
};
const COLORS = (t) => ({ reviews: t.accent, proofs: t.done, tickets: t.working });

function age(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (!Number.isFinite(mins)) return "";
  return mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
}

// Developer tools reads this once when it opens and shows that page.
function openDeveloperTools(section) {
  setShared("devtools.open-section", section);
  openOverlay({ mod: "developer-tools", kind: "dialog", width: 0.7, height: 0.8 });
}

export default class Review extends View {
  init(_props, cx) {
    this.all = {}; // every workspace's items by kind; this.byKind is the workspace on screen
    this.byKind = {};
    this.error = "";
    if (checking()) { this.all = SAMPLE; return; }
    for (const kind of KINDS.filter((k) => k.file)) {
      const file = `${home()}/.claude/${kind.file}`;
      const dir = file.replace(/\/[^/]*$/, "");
      cx.spawn(async (cx) => {
        for (;;) {
          try { this.all[kind.key] = pending(await readTextFile(file) ?? ""); } catch (e) { this.error = String(e); }
          setShared("review.openByRoot", { ...(shared("review.openByRoot") ?? {}), [kind.key]: countByRoot(this.all[kind.key]) });
          cx.notify();
          if ((await watchFolder(dir).catch(() => null)) === null) return;
        }
      });
    }
  }

  // One bar split by kind, so the mix reads at a glance.
  distribution(t, sum) {
    const colors = COLORS(t);
    return h_flex().mx(12).mb(10).h(6).rounded(3).overflow_hidden().bg(t.raised)
      .children(sum === 0 ? [] : KINDS.filter((k) => this.byKind[k.key]?.length)
        .map((k) => div().h_full().flex_basis(0).flex_grow(this.byKind[k.key].length).bg(colors[k.key])));
  }

  section(t, kind) {
    const items = this.byKind[kind.key] ?? [];
    return v_flex().flex_none().gap(2)
      .child(h_flex().id(`head-${kind.key}`).h(28).px(6).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`Open ${kind.label} in Developer tools`)
        .on_click(() => openDeveloperTools(kind.key))
        .child(div().size(8).rounded_full().bg(COLORS(t)[kind.key]))
        .child(div().flex_1().text_size(12.5).font_semibold().text_color(t.foreground).child(kind.label))
        .child(div().px(6).py(1).rounded(4).text_size(11).bg(items.length ? t.accent : t.raised)
          .text_color(items.length ? t.accent_foreground : t.muted).child(String(items.length))))
      .when(items.length === 0, (el) => el.child(div().px(22).pb(4).text_size(11.5).text_color(t.dim).child("Nothing waiting.")))
      .children(items.map((r) => h_flex().id(`item-${r.id}`).min_h(26).px(6).pl(22).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(() => openDeveloperTools(kind.key))
        .tooltip([r.title, r.asker && `From ${r.asker}`, r.due && `Due: ${r.due}`].filter(Boolean).join("\n"))
        .child(div().flex_none().w(34).text_size(11.5).text_color(t.dim).child(r.id))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(r.title || "(no title)"))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(r.at ? age(r.at) : ""))));
  }

  render() {
    const t = theme();
    if (!checking()) this.all.tickets = shared("review.tickets") ?? [];
    this.byKind = inRoot(this.all, shared("root.active"));
    const sum = total(this.byKind);
    return v_flex().id("review-root").size_full().min_h(0).bg(t.chrome)
      .child(h_flex().px(12).pt(10).pb(8).gap(6).items_center()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Review"))
        .child(div().px(6).py(1).rounded(4).text_size(10.5).bg(t.raised).text_color(sum ? t.accent : t.muted).child(`${sum} waiting`))
        .child(div().flex_1())
        .child(div().id("open-tools").px(4).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .tooltip("Open Developer tools").on_click(() => openDeveloperTools(KINDS[0].key))
          .child(svg("mods/review/review.svg").size(14))))
      .child(this.distribution(t, sum))
      .when(Boolean(this.error), (el) => el.child(div().px(12).pb(6).text_size(11.5).text_color(t.ansi1).child(this.error)))
      .child(v_flex().id("review-list").flex_1().min_h(0).px(6).pb(8).gap(10).overflow_y_scrollbar()
        .children(KINDS.map((k) => this.section(t, k))));
  }
}
