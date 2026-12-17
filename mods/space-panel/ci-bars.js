// CI on the space cards: one bar per open PR the space works on, one segment per check, drawn
// like the flow bars. Cancelled and timed-out runs get their own colours, never green.
import { div } from "gpui-kit";
import { exec } from "herdr";
import { h_flex, v_flex } from "gpui-base";
import { LABELS } from "./ci.js";

function look(t, state) {
  switch (state) {
    case "passed": return { bg: t.ansi2 };
    case "failed": return { bg: t.ansi1 };
    case "timed_out": return { bg: t.ansi5 };
    case "cancelled": return { bg: t.dim };
    case "running": return { bg: t.ansi3, pulse: true };
    case "queued": return { bg: t.raised, ring: t.ansi3 };
    default: return { bg: t.raised };
  }
}

function tail(p) {
  const c = p.counts;
  if (p.state === "none") return "–";
  if (c.running || c.queued) return `${(c.running ?? 0) + (c.queued ?? 0)} left`;
  if (p.state === "failed") return `${c.failed} ✗`;
  if (p.state === "timed_out") return "t/o";
  if (p.state === "cancelled") return "stop";
  return "✓";
}

function tip(p) {
  const counts = Object.entries(p.counts).map(([s, n]) => `${n} ${LABELS[s].toLowerCase()}`).join(", ");
  const open = p.checks.filter((c) => !["passed", "skipped"].includes(c.state))
    .map((c) => `${LABELS[c.state]}: ${c.workflow ? `${c.workflow} / ` : ""}${c.name}`);
  return [`CI · ${p.repo} #${p.number}${p.draft ? " (draft)" : ""}: ${p.title}`, `${LABELS[p.state]} · ${counts || "no checks"} · ${p.sha}`,
    ...open.slice(0, 8), p.superseded ? `${p.superseded} older run(s) replaced` : "", "Click: open the PR's checks"].filter(Boolean).join("\n");
}

// The bars, or null when the space has no open PR with CI data. compact: the narrow sidebar's strips.
export function ciBars(t, idBase, list, compact) {
  if (!list.length) return null;
  return v_flex().id(`${idBase}-ci`).gap(compact ? 2 : 3).w_full().px(compact ? 6 : 4).pt(2).children(list.map((p, j) => {
    const segs = (p.checks.length ? p.checks : [{ state: "none" }]).map((c) => {
      const l = look(t, c.state);
      return div().flex_1().h(compact ? 3 : 4).rounded(2).bg(l.bg)
        .when(Boolean(l.ring) && !compact, (el) => el.border_1().border_color(l.ring))
        .when(Boolean(l.pulse), (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 }));
    });
    const bar = h_flex().flex_1().min_w(0).gap(2).items_center().when(p.draft, (el) => el.opacity(0.6)).children(segs);
    const row = h_flex().id(`${idBase}-ci-${j}`).w_full().tooltip(tip(p))
      .accessibility_label(`${p.repo} pull request ${p.number} CI: ${LABELS[p.state]}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [`${p.url}/checks`]); });
    if (compact) return row.child(bar);
    const tone = ["none", "queued", "skipped"].includes(p.state) ? t.muted : look(t, p.state).bg;
    return row.gap(6).items_center().cursor_pointer()
      .child(h_flex().w(74).flex_none().gap(4).items_center().overflow_hidden()
        .child(div().flex_none().text_size(9.5).text_color(t.dim).child("ci"))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(tone).child(`${p.number}`)))
      .child(bar)
      .child(div().w(30).flex_none().text_size(10.5).text_color(t.dim).child(tail(p)));
  }));
}
