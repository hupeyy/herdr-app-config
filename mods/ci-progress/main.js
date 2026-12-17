// CI progress: my open PRs in the right sidebar, one flow-style bar per PR and one segment per check.
// Reads GitHub once a minute (read-only GraphQL search) while the window shows, or on ↻.
// Copies share the last answer, so a reload or a second copy does not ask again.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, shared, setShared, checking, window } from "herdr";
import { QUERY, POLL_MS, LABELS, searchFor, parse, summary, age } from "./ci.js";

const ORG = "ripplepoint";
const KEY = "ci-progress.data";

// Each state its own look, so a cancelled or timed-out run never passes for green.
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
  if (p.state === "timed_out") return "timeout";
  if (p.state === "cancelled") return "cancel";
  return "✓";
}

function tip(p) {
  const counts = Object.entries(p.counts).map(([s, n]) => `${n} ${LABELS[s].toLowerCase()}`).join(", ");
  const bad = p.checks.filter((c) => !["passed", "skipped"].includes(c.state))
    .map((c) => `${LABELS[c.state]}: ${c.workflow ? `${c.workflow} / ` : ""}${c.name}`);
  return [`${p.repo} #${p.number}${p.draft ? " (draft)" : ""}: ${p.title}`, `${LABELS[p.state]} · ${counts || "no checks"} · ${p.sha}`,
    ...bad.slice(0, 8), p.superseded ? `${p.superseded} older run(s) replaced` : ""].filter(Boolean).join("\n");
}

export default class CiProgress extends View {
  init(_props, cx) {
    this.loading = false;
    if (checking()) return;
    cx.timer.every(POLL_MS, (cx) => { if (window()?.visible) this.refresh(cx); });
    this.refresh(cx);
  }

  refresh(cx, force = false) {
    const data = shared(KEY);
    if (this.loading || (!force && data && Date.now() - data.at < POLL_MS - 5000)) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["api", "graphql", "-f", `query=${QUERY}`, "-f", `q=${searchFor(ORG)}`], { timeout: 30000 });
        if (r.code !== 0 && r.code != null) throw new Error((r.stderr || r.stdout || "gh failed").trim().split("\n")[0]);
        const json = JSON.parse(r.stdout);
        if (json.errors?.length && !json.data) throw new Error(json.errors[0].message);
        setShared(KEY, { at: Date.now(), prs: parse(json), error: null });
      } catch (e) {
        setShared(KEY, { ...(shared(KEY) ?? { prs: [] }), at: Date.now(), error: String(e?.message ?? e) });
      }
      this.loading = false;
      cx.notify();
    });
  }

  row(t, p, i) {
    const segs = (p.checks.length ? p.checks : [{ state: "none" }]).map((c, j) => {
      const l = look(t, c.state);
      return div().id(`seg-${i}-${j}`).flex_1().h(4).rounded(2).bg(l.bg)
        .when(Boolean(l.ring), (el) => el.border_1().border_color(l.ring))
        .when(Boolean(l.pulse), (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 }));
    });
    const tone = look(t, p.state).bg;
    return h_flex().id(`pr-${i}`).w_full().gap(6).items_center().px(4).h(18).rounded(3).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(tip(p))
      .accessibility_label(`${p.repo} pull request ${p.number}: ${LABELS[p.state]}`)
      .on_click(() => { exec("open", [p.url]); })
      .child(h_flex().w(84).flex_none().gap(4).items_center().overflow_hidden()
        .child(div().flex_none().text_size(9.5).text_color(t.dim).child(p.repo.replace(/^RP_/, "").replace(/_Backend$/, " BE").slice(0, 8)))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(p.state === "none" || p.state === "queued" ? t.muted : tone)
          .child(`#${p.number}`)))
      .child(h_flex().flex_1().min_w(0).gap(2).items_center().when(p.draft, (el) => el.opacity(0.6)).children(segs))
      .child(div().w(40).flex_none().text_size(10.5).text_color(t.dim).child(tail(p)));
  }

  render(cx) {
    const t = theme();
    const data = shared(KEY);
    const prs = data?.prs ?? [];
    const s = summary(prs);
    const status = this.loading ? "updating…" : data?.error ? "offline" : data ? age(new Date(data.at).toISOString()) : "";
    const header = h_flex().w_full().h(22).px(8).gap(6).items_center()
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("CI"))
      .when(s.bad > 0, (el) => el.child(div().text_size(10.5).text_color(t.ansi1).child(`${s.bad} need a look`)))
      .when(s.busy > 0, (el) => el.child(div().text_size(10.5).text_color(t.ansi3).child(`${s.busy} running`)))
      .child(div().flex_1())
      .child(div().text_size(10).text_color(data?.error ? t.ansi1 : t.dim).when(Boolean(data?.error), (el) => el.tooltip(data.error)).child(status))
      .child(div().id("ci-refresh").px(4).rounded(3).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((st) => st.text_color(t.foreground).bg(t.hover)).tooltip("Refresh now")
        .accessibility_label("Refresh CI").on_click((_e, cx) => this.refresh(cx, true)).child("↻"));
    const body = !data ? div().px(8).text_size(10.5).text_color(t.dim).child("Loading…")
      : !prs.length ? div().px(8).text_size(10.5).text_color(t.dim).child("No open PRs.")
      : v_flex().id("ci-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).gap(1).children(prs.map((p, i) => this.row(t, p, i)));
    return v_flex().id("root").size_full().bg(t.chrome).border_t_1().border_color(t.border).pb(4).child(header).child(body);
  }
}
