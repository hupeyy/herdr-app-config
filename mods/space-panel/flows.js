// Progress on the space cards: one thin bar per /flow run, and per PR in a pr-review, pr-resolve or
// standalone code-review run, each in its own colour, with its kind as a short tag. flows.mjs
// reads ~/.claude/flow/*.md; main.js watches the folder.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

// Each kind's steps, from its skill's phases. "skip:" in a file names the ones a run leaves out.
const KINDS = {
  "flow": { tag: "flow", steps: ["Frame", "Plan", "Red", "Implement", "Verify", "Break", "Fix + retest", "Ship", "Summary"] },
  "pr-review": { tag: "review", steps: ["Targets", "Review", "Run", "Verify", "Approval", "Fix", "Post", "Hand off"] },
  "pr-resolve": { tag: "resolve", steps: ["Collect", "Triage", "Approval", "Fix", "Push", "Reply + resolve", "Gate", "Hand off", "Merge"] },
  "code-review": { tag: "cr", steps: ["Resolve", "Breakers", "Refuter", "CI", "Report", "Comment / fix", "Hand off", "Merge"] },
};
const kindOf = (f) => KINDS[f.kind] ?? KINDS.flow;
const PALETTE = ["ansi4", "ansi5", "ansi6", "ansi2", "ansi3"]; // red stays for errors
const DONE_SHOWN_MS = 24 * 3600 * 1000;

const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const norm = (p) => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

// The flows that belong to a space. Its "space:" line decides; without one, the flow's worktree
// holding a pane's folder, its ticket key on the card, or its branch.
export function flowsOf(flows, space, { cwds, key }) {
  const now = Date.now();
  return flows.filter((f) => {
    if (f.gone || (f.done && now - f.at > DONE_SHOWN_MS)) return false;
    if (f.space) return f.space === space.id;
    const wt = norm(f.worktree);
    if (wt && cwds.some((c) => { const n = norm(c); return n === wt || n.startsWith(`${wt}/`); })) return true;
    if (key && f.key.toUpperCase() === key) return true;
    return Boolean(f.branch && space.branch && f.branch === space.branch);
  }).sort((a, b) => Number(a.done) - Number(b.done) || a.key.localeCompare(b.key)); // unfinished first
}

// Each flow's colour: fixed by its key, bumped to the next free one inside a space.
function colours(t, list) {
  const used = new Set();
  return list.map((f) => {
    let i = hash(f.key) % PALETTE.length;
    for (let n = 0; n < PALETTE.length && used.has(i); n++) i = (i + 1) % PALETTE.length;
    used.add(i);
    return t[PALETTE[i]] ?? t.accent;
  });
}

// "RIPPLE-4073" -> "4073", a stack part "RIPPLE-4073-p2" -> "4073 p2", a branch -> its tail.
// "RIPPLE-4073" -> "4073", a stack part "RIPPLE-4073-p2" -> "4073 p2", a PR "RP_25#1697" -> "1697",
// a branch -> its tail.
const short = (key) => {
  const m = key.match(/^[A-Z][A-Z0-9]+-(\d+)(?:-(p\d+))?$/i);
  if (m) return [m[1], m[2]].filter(Boolean).join(" ");
  return key.match(/#(\d+)$/)?.[1] ?? key.split("/").pop().slice(-10);
};

function tip(f) {
  const k = kindOf(f);
  const where = f.done ? "done" : `${f.step} ${k.steps[f.step] ?? f.name}${f.round ? ` (round ${f.round})` : ""}`;
  const live = f.live && f.live.state === "OPEN" && (f.live.left || f.live.changes)
    ? `Still open: ${[f.live.left && `${f.live.left} unresolved thread${f.live.left === 1 ? "" : "s"}`, f.live.changes && "changes requested"].filter(Boolean).join(", ")}${f.reopened ? " (the run said done)" : ""}` : null;
  return [`${k.tag} \u00b7 ${f.key}${f.title ? `: ${f.title}` : ""}`, `Step ${where} of ${k.steps.length - 1}`, live, [f.risk && `risk ${f.risk}`, f.repo].filter(Boolean).join(" · ")]
    .filter(Boolean).join("\n");
}

const FOLD = 5; // bars shown before "+N more"

// The bars, or null when the space has no flow. compact: the narrow sidebar's 3 px strips.
// More than FOLD: the first FOLD and a "+N more" line; open (toggled by onFold) shows them all.
export function flowBars(t, idBase, list, compact, open = false, onFold = null) {
  if (!list.length) return null;
  const cs = colours(t, list);
  const extra = compact ? 0 : list.length - FOLD;
  const shown = extra > 0 && !open ? list.slice(0, FOLD) : list;
  const fold = extra > 0 && onFold ? h_flex().id(`${idBase}-fold`).pl(4).h(16).items_center().text_size(10.5).text_color(t.dim)
    .cursor_pointer().hover((s) => s.text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onFold(cx); })
    .child(open ? "Show less" : `+${extra} more`) : null;
  return v_flex().id(`${idBase}-flows`).gap(compact ? 2 : 3).w_full().px(compact ? 6 : 4).pt(2).children(shown.map((f, j) => {
    const c = cs[j];
    const k = kindOf(f);
    const last = k.steps.length - 1;
    // A skipped step: a short dash in the gap, filled or not like its neighbours.
    const segs = k.steps.map((_, i) => {
      const past = f.done || i < f.step, now = !f.done && i === f.step;
      if (f.skip?.includes(i) && !now) return div().w(4).h(compact ? 1 : 2).rounded(1).bg(past ? c : t.raised).opacity(0.5);
      return div().flex_1().h(compact ? 3 : 4).rounded(2)
        .bg(past || now ? c : t.raised).opacity(past ? 0.55 : 1)
        .when(now && !compact, (el) => el.border_1().border_color(t.foreground));
    });
    const bar = h_flex().flex_1().min_w(0).gap(2).items_center().children(segs);
    if (compact) return h_flex().id(`${idBase}-flow-${j}`).w_full().tooltip(tip(f)).child(bar);
    return h_flex().id(`${idBase}-flow-${j}`).w_full().gap(6).items_center().tooltip(tip(f))
      .child(h_flex().w(74).flex_none().gap(4).items_center().overflow_hidden()
        .child(div().flex_none().text_size(9.5).text_color(t.dim).child(k.tag))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(c).child(short(f.key))))
      .child(bar)
      .child(div().w(30).flex_none().text_size(10.5).text_color(t.dim)
        .child(f.done ? "✓" : f.live?.left ? `${f.live.left} left` : f.round ? `r${f.round}` : `${f.step}/${last}`));
  })).when(Boolean(fold), (el) => el.child(fold));
}
