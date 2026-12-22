// Linear, Jira and GitHub, Orca style. props.view "rail" is the compact sidebar block (props.rail
// "linear", "jira" or "github" draws only that side, as the panel's tabs); with no view (opened by
// mod.open or a tab) it is the full board. Each source can be switched off (integrations.js).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, Avatar, AvatarImage, AvatarFallback } from "gpui-base";
import { spaces, focused, panes, props, theme, layout, closeOverlay, openOverlay, notify, run, shared, setShared, settings } from "herdr";

// One board at a time. An open board holds a lease in shared("tasks.board"), renewed every 15 s
// and cleared by close(); a crash that skips close() lets it lapse after 40 s. The rail never
// opens its own overlay: it posts shared("tasks.request"), which an open board takes, and opens
// the board with mod.open (the same toggle as ctrl-shift-j) only when none holds the lease.
const BOARD = "tasks.board";
const REQUEST = "tasks.request";
// Rail lists run lowest number first: a PR's number, a ticket or issue key's number (RPT-3980).
const numberOf = (x) => Number(x?.number ?? String(x?.key ?? "").split("-").pop()) || Infinity;
const byNumber = (list) => [...list].sort((a, b) => numberOf(a) - numberOf(b) || 0);
// The tickets and PRs open as tabs in the board, in tab order.
const OPEN = "tasks.open";
const tabId = (x) => (x.kind === "ticket" ? `t:${x.key}` : x.kind === "linear" ? `l:${x.key}` : `p:${x.url}`);
const BOARD_LEASE_MS = 40000;
const boardOpen = () => Date.now() - (shared(BOARD)?.at ?? 0) < BOARD_LEASE_MS;
import { POLL_MS, RECHECK_MS, STALE_MS, snapshot, refresh, forBranch, withMoves, moveTicket, prAction, showRoot } from "./data.js";
import { ticketDrawer, prPage, labelChips } from "./detail.js";
import { toolbar, jiraBody } from "./jira.js";
import { ink, onFill } from "./colors.js";
import { brand } from "./brand.js";
import { trackImages, downloadImages, readyImage } from "./images.js";
import { PR_ACTIONS, prActions, ownMenu, openPrMenu } from "./pr-menu.js";
import { approvalSlots, approvalSummary } from "./approvals.js";
import { PRESETS, setPrPrefs, prData, filteredPrs, prGroupsOf, prToolbar } from "./prs.js";
import { INTEGRATIONS, integrations, setEnabled } from "./integrations.js";
import { moveIssue } from "./linear-data.js";
import { linearToolbar, linearBody, linearDrawer, linearIssues, keyForm, avatar as linearAvatar, linearAvatars } from "./linear.js";

// Which mark a board tab and a rail section carry.
const TAB_BRAND = { linear: "linear", jira: "jira", prs: "github" };
// The brand of a ticket, issue or PR tab.
const markOf = (x) => (x.kind === "ticket" ? "jira" : x.kind === "linear" ? "linear" : "github");

// The surface this render draws on (rail: chrome, board: popover), for readable status text.
// Set at the start of each render, which runs to the end before another copy renders.
let paper = null;


const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const CI = { SUCCESS: ["✓", "passing", "done"], FAILURE: ["✗", "failing", "blocked"], ERROR: ["✗", "error", "blocked"], PENDING: ["●", "running", "working"], EXPECTED: ["●", "waiting", "working"] };
const TASK_ICON = (name) => `mods/tasks/icons/${name}.svg`;
const CATEGORY = { indeterminate: "working", done: "done", new: "muted" };
const CATEGORY_ORDER = { indeterminate: 0, new: 1, done: 2 };
// The board's tabs, each shown only while its integration is on.
const ALL_TABS = [["linear", "Linear", "linear"], ["jira", "Jira", "jira"], ["prs", "GitHub", "github"]];
const boardTabs = () => { const on = integrations(); return ALL_TABS.filter(([, , source]) => on[source]); };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
// The review requests' authors as GitHub avatars, keyed in the shared image cache.
const authorAvatars = (snap) => (snap?.review ?? []).filter((p) => p.avatar).flatMap((p) => trackImages("github", `![](${p.avatar})`));

// A request's author as their avatar (initial until it downloads); the name is the tooltip and the screen-reader label.
function authorAvatar(t, pr) {
  const path = readyImage("github", pr.avatar);
  const root = Avatar.new().w(16).h(16).flex_none().rounded_full().overflow_hidden().bg(t.raised);
  return div().id(`author-${pr.url}`).flex_none().tooltip(pr.author).accessibility_label(pr.author)
    .child((path ? root.image(AvatarImage.new(path).size_full().rounded_full()) : root)
      .fallback(AvatarFallback.new().size_full().flex().items_center().justify_center()
        .text_size(9).font_semibold().text_color(t.muted).child((pr.author[0] ?? "?").toUpperCase())));
}

// The rail goes compact when it is drawn under 160 px. Its measured width (on_size_change) decides;
// before the first measure, the column's layout size clamped to its min and max. The raw px alone
// misleads: a panel dragged to 24 px stays in the layout while herdr draws it at its 280 px min.
const COMPACT_PX = 160;
function layoutWidth() {
  const col = find(layout(), props()?.column ?? "sidebar");
  const px = col?.size?.px;
  if (px == null) return Infinity;
  return Math.min(Math.max(px, col.min ?? 0), col.max ?? Infinity);
}
const narrow = (measured) => (measured ?? layoutWidth()) < COMPACT_PX;
// Under Agents the rail needs a top border; alone in its own column it does not.
const ownColumn = () => Boolean(props()?.column);

function age(snap) {
  if (!snap) return "loading…";
  const m = Math.floor((Date.now() - snap.at) / 60000);
  return m < 1 ? "just now" : `${m}m ago`;
}

// The branch of the shown space: its focused pane's, else the space's first terminal's.
function currentBranch() {
  const f = focused();
  const pane = panes().find((p) => p.pane === f?.pane);
  return pane?.branch ?? spaces().find((s) => s.active)?.branch ?? null;
}

const pill = (t, text, tone) =>
  div().flex_none().px(6).h(18).rounded(5).items_center().text_size(11).font_medium()
    .bg(t[tone] ?? t.muted).text_color(onFill(t, t[tone] ?? t.muted)).child(text);

const ciBadge = (t, pr, long) => {
  const [glyph, word, tone] = CI[pr.checks] ?? ["", "", "dim"];
  return div().flex_none().text_color(ink(t, tone, paper)).child(long ? (glyph ? `${glyph} ${word}` : "") : glyph);
};

// Merge conflicts with the base branch: a red chip, or nothing.
const CONFLICT_TIP = "Merge conflicts with the base branch: rebase or merge it before it can merge";
const conflictChip = (t, pr) => (pr.conflicts
  ? div().id(`cf-${pr.url}`).flex_none().items_center().flex().text_color(ink(t, "blocked", paper))
    .role("image").accessibility_label(CONFLICT_TIP).tooltip(CONFLICT_TIP)
    .child(svg(TASK_ICON("fists-clash")).size(18))
  : null);

const names = (list) => list.map((x) => x.who).join(", ");

// PRs Alex marked "one approval is enough", by URL.
const ONE_OK = "tasks.oneApproval";
const oneIsEnough = (url) => Boolean((shared(ONE_OK) ?? {})[url]);
function toggleOneIsEnough(url) {
  const marks = { ...(shared(ONE_OK) ?? {}) };
  if (marks[url]) delete marks[url]; else marks[url] = Date.now();
  setShared(ONE_OK, marks);
}

const ARC_TONE = { approved: "done", changes: "blocked", waiting: "dim", waived: "dim" };
const SLOT_WORD = { approved: "approved", changes: "asked for changes", waiting: "not yet", waived: "not needed" };
const CENTER_TONE = { ready: "done", changes: "blocked", waiting: "muted" };

// The approval ring: one arc per reviewer, the verdict or the count in its middle.
function approvalRing(t, slots, sum, size) {
  const arc = (side, s) => svg(TASK_ICON(`ring-${side}${s.state === "waived" ? "-waived" : ""}`)).size(size).absolute().inset_0()
    .text_color(ink(t, ARC_TONE[s.state], paper));
  // Glyphs, not text: text centres by its line box, which sat the digit off-centre. The count is 0 or 1.
  const glyph = { ready: "ring-check", changes: "ring-x", waiting: `ring-${sum.approved}` }[sum.verdict];
  const center = svg(TASK_ICON(glyph)).size(size).absolute().inset_0().text_color(ink(t, CENTER_TONE[sum.verdict], paper));
  return div().relative().size(size).flex_none().child(arc("left", slots[0])).child(arc("right", slots[1])).child(center);
}

function approvalTip(pr, slots, sum, oneOk) {
  const who = slots.filter((s) => s.who && s.state !== "waived").map((s) => `${s.who}: ${SLOT_WORD[s.state]}`).join(", ");
  const rule = oneOk ? "Alex said one approval is enough" : "Needs two approvals";
  const again = pr.askedAgain?.length ? `. Asked again: ${names(pr.askedAgain)}` : "";
  return `${sum.approved} of ${sum.needed} approvals (${rule})${who ? `. ${who}` : ""}${again}`;
}

// The cycle icon: a reviewer was asked again after reviewing (who, and what they said before, in the tooltip).
function rereviewIcon(t, pr) {
  const tip = `Review requested again from ${pr.askedAgain.map((a) => `${a.who} (${a.was === "CHANGES_REQUESTED" ? "asked for changes" : a.was.toLowerCase()} before), on ${day(a.at)}`).join("; ")}`;
  return svg(TASK_ICON("refresh-cw")).size(13).flex_none().text_color(ink(t, "working", paper)).tooltip(tip);
}

// The rail shows the icon alone; the board (long) adds the word. Drafts keep the draft icon.
const reviewBadge = (t, pr, long) => {
  if (pr.draft) {
    const tip = "Draft: not ready for review";
    return h_flex().id(`rv-${pr.url}`).flex_none().gap(5).items_center().text_color(ink(t, "dim", paper))
      .role("image").accessibility_label(tip).tooltip(tip)
      .child(svg(ICON("square-pen")).size(13).flex_none())
      .when(Boolean(long), (el) => el.child(div().text_size(11.5).child("draft")));
  }
  const oneOk = oneIsEnough(pr.url);
  const slots = approvalSlots(pr, oneOk);
  const sum = approvalSummary(slots);
  const tip = approvalTip(pr, slots, sum, oneOk);
  return h_flex().id(`rv-${pr.url}`).flex_none().gap(5).items_center().text_color(ink(t, CENTER_TONE[sum.verdict], paper))
    .role("image").accessibility_label(tip).tooltip(tip)
    .when(Boolean(pr.askedAgain?.length), (el) => el.child(rereviewIcon(t, pr)))
    .child(approvalRing(t, slots, sum, 16))
    .when(Boolean(long), (el) => el.child(div().text_size(11.5).child(sum.word)));
};

// My own review on a PR someone else wrote: re-requested (asked again after I reviewed) wins over
// the verdict I left. The board's `long` form adds the verdict to "re-requested"; the rail keeps it short.
const MY_REVIEW = { APPROVED: ["✓", "approved", "done"], CHANGES_REQUESTED: ["✗", "changes", "blocked"], COMMENTED: ["●", "commented", "muted"], DISMISSED: ["–", "dismissed", "dim"] };
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");

const myReviewBadge = (t, pr, long) => {
  if (!pr.myReview) return div().flex_none();
  const [glyph, word, tone] = MY_REVIEW[pr.myReview.state] ?? ["●", pr.myReview.state.toLowerCase(), "muted"];
  const tip = `You ${word === "changes" ? "requested changes" : word} on ${day(pr.myReview.at)}`
    + (pr.rerequested ? `; review requested again on ${day(pr.requestedAt)}` : "");
  // A glyph alone says nothing to a screen reader: the image role keeps the label in the tree.
  const mark = (tone) => div().flex_none().role("image").accessibility_label(pr.rerequested ? `Re-requested. ${tip}` : tip)
    .text_color(ink(t, tone, paper)).tooltip(tip);
  if (long === "glyph") return mark(tone).child(glyph); // the rail: the review badge beside it shows a re-request
  return pr.rerequested
    ? mark("working").child(long ? `↻ re-requested (${word})` : "↻ re-requested")
    : mark(tone).child(`${glyph} ${word}`);
};

export default class Tasks extends View {
  init(_props, cx) {
    // The PR actions popup is this mod too; it must not take the board path (focus, board lease).
    this.prMenu = props()?.prMenu ?? null;
    if (this.prMenu) {
      this.at = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.rail = props()?.view === "rail";
    this.tab = boardTabs()[0]?.[0] ?? "linear";
    this.folded = new Set(["rail-sprint"]);
    this.foldedDone = false;
    if (!this.rail) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.search = InputState.new({ placeholder: "Search key, summary or epic   ( / )" });
      this.search.on("change", (_e, cx) => cx.notify());
      // Board shortcuts pause while typing, so "r" in a search does not refresh.
      this.search.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.search.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      this.prSearch = InputState.new({ placeholder: "Search #, title, branch, ticket or author   ( / )" });
      this.prSearch.on("change", (_e, cx) => cx.notify());
      this.prSearch.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.prSearch.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      this.linearSearch = InputState.new({ placeholder: "Search key, title or project   ( / )" });
      this.linearSearch.on("change", (_e, cx) => cx.notify());
      this.linearSearch.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.linearSearch.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      this.linearKey = InputState.new({ placeholder: "lin_api_…" });
      this.linearKey.set_masked(true);
      this.linearKey.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.linearKey.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      this.linearComment = TextareaState.new({ placeholder: "Add a Linear comment (markdown)…", rows: 3 });
      this.linearComment.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.linearComment.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      this.comment = TextareaState.new({ placeholder: "Add a Jira comment…", rows: 3 });
      this.comment.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
      this.comment.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      // The PR page's review boxes: a PR comment, a line comment or thread reply, and the review summary.
      for (const [field, placeholder] of [["ghComment", "Comment on this pull request (markdown)…"],
        ["ghLine", "Leave a comment (markdown)…"], ["ghReview", "Review summary (optional)…"]]) {
        this[field] = TextareaState.new({ placeholder, rows: 3 });
        this[field].on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
        this[field].on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
      }
      // Detail views: a ticket drawer or a PR page. The rail opens the board straight onto one.
      this.details = new Map();
      // A request younger than a few seconds is the click that opened this board.
      const request = shared(REQUEST);
      this.seenRequest = request?.at ?? 0;
      // Open tickets and PRs are tabs (shared "tasks.open"; closing the board keeps only pinned ones);
      // this.detail is the shown one, null for the Board tab.
      this.open = (shared(OPEN) ?? []).filter((x) => x?.kind);
      this.detail = null;
      if (request && Date.now() - request.at < 5000) this.takeRequest(request.target);
      this.holdBoard();
      cx.timer.every(15000, () => this.holdBoard());
    }
    this.move = (ticket, column, cx) => cx.spawn(async (cx) => { await moveTicket(ticket, column); cx.notify(); });
    this.moveLinear = (issue, column, cx) => cx.spawn(async (cx) => { await moveIssue(issue, column); cx.notify(); });
    const tick = (cx, force) => cx.spawn(async (cx) => {
      await refresh({ force });
      cx.notify();
      if (this.rail && props()?.rail === "github") await downloadImages(authorAvatars(snapshot()), () => cx.notify());
      if (!this.rail || props()?.rail === "linear") await downloadImages(linearAvatars(snapshot()), () => cx.notify());
    });
    this.reload = (cx) => tick(cx, true);
    this.poll = (cx) => tick(cx, false);
    // Each copy polls; refresh() skips the call when another copy fetched within the poll.
    cx.timer.every(POLL_MS, (cx) => tick(cx, false));
    cx.timer.every(RECHECK_MS, (cx) => { if (snapshot()?.recheck) tick(cx, false); });
    tick(cx, false);
    // Repaints the "updated Nm ago" text; the data itself is shared and re-renders by itself.
    cx.timer.every(60000, (cx) => cx.notify());
  }

  fold(id, cx) {
    this.folded.has(id) ? this.folded.delete(id) : this.folded.add(id);
    cx.notify();
  }

  header(t, id, label, count, tone, mark) {
    const open = !this.folded.has(id);
    return h_flex().id(id).px(8).pt(8).h(28).flex_none().gap(6).items_center()
      .text_size(11).font_medium().cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.fold(id, cx))
      .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(11).flex_none().text_color(t.dim))
      .when(Boolean(mark), (el) => el.child(brand(t, mark, 11, t.chrome)))
      .child(div().truncate().text_color(tone ? ink({ ...t, blue: t.accent }, tone, paper) : t.dim).child(label))
      .child(div().text_color(t.dim).child(String(count)));
  }

  // A request opens a ticket or PR ({ kind, ... }), several at once ({ targets: [...] }, from a
  // dev workspace's Jira or GitHub button), or one of the board's lists ({ tab }).
  // A request from a dev workspace's button carries `workspace`: the tabs left open for other
  // workspaces close first (pinned ones stay), so the strip shows that workspace's tickets and PRs.
  // `clear` closes every unpinned tab first (Developer tools > Reviews, Open all pending).
  takeRequest(target) {
    if (target?.clear) this.closeUnpinned();
    if (target?.workspace) this.keepWorkspace(target.workspace);
    if (target?.targets) this.openTabs(target.targets.map((x) => ({ ...this.retarget(x), workspace: target.workspace })));
    else if (target?.tab && PRESETS[target.tab]) { setPrPrefs(PRESETS[target.tab]); this.tab = "prs"; this.detail = null; }
    else if (target?.tab) { this.tab = this.shownTab(target.tab); this.detail = null; }
    else if (target?.kind) this.openTabs([this.retarget(target)]);
  }

  // Other mods ask for a "ticket" by key (a dev workspace's ticket button): a key Linear holds, or
  // any key while Jira is off, opens as a Linear issue.
  retarget(x) {
    if (x?.kind !== "ticket") return x;
    const on = integrations();
    const issue = linearIssues(snapshot()).find((i) => i.key === x.key);
    return on.linear && (issue || !on.jira) ? { kind: "linear", key: x.key, url: issue?.url ?? x.url } : x;
  }

  // A tab that is switched off falls back to the first one that is on (the tickets side first).
  shownTab(tab) {
    const tabs = boardTabs().map(([id]) => id);
    if (tabs.includes(tab)) return tab;
    if (tab === "jira" && tabs.includes("linear")) return "linear";
    if (tab === "linear" && tabs.includes("jira")) return "jira";
    return tabs[0] ?? tab;
  }

  keepWorkspace(workspace) {
    this.open = this.open.filter((o) => o.pinned || o.workspace === workspace);
    setShared(OPEN, this.open);
    if (this.detail && !this.open.some((o) => tabId(o) === tabId(this.detail))) this.show(null);
  }

  closeUnpinned() {
    this.open = this.open.filter((o) => o.pinned);
    setShared(OPEN, this.open);
    if (this.detail && !this.open.some((o) => tabId(o) === tabId(this.detail))) this.show(null);
  }

  // Adds each target as a tab (an open one is reused) and shows the first.
  openTabs(targets) {
    const list = targets.filter((x) => x?.kind);
    if (!list.length) return;
    for (const x of list) if (!this.open.some((o) => tabId(o) === tabId(x))) this.open.push(x);
    setShared(OPEN, this.open);
    this.show(this.open.find((o) => tabId(o) === tabId(list[0])));
  }

  // A pinned tab stays through workspace switches, Close all and closing the board; pinned tabs sit first.
  togglePin(target, cx) {
    this.open = this.open.map((o) => (tabId(o) === tabId(target) ? { ...o, pinned: !o.pinned } : o));
    this.open = [...this.open.filter((o) => o.pinned), ...this.open.filter((o) => !o.pinned)];
    setShared(OPEN, this.open);
    cx.notify();
  }

  show(target) {
    this.detail = target ?? null;
    this.prTab = "conversation";
    this.prFile = null;
  }

  closeTab(target, cx) {
    const i = this.open.findIndex((o) => tabId(o) === tabId(target));
    if (i < 0) return;
    this.open.splice(i, 1);
    setShared(OPEN, this.open);
    if (this.detail && tabId(this.detail) === tabId(target)) this.show(this.open[Math.min(i, this.open.length - 1)] ?? null);
    cx.notify();
  }

  // Board, then one tab per open ticket or PR, like browser tabs.
  tabStrip(t) {
    const snap = snapshot();
    const label = (x) => (x.kind === "ticket" || x.kind === "linear" ? x.key : (() => {
      const m = x.url?.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/);
      return m ? `${m[1]} #${m[2]}` : "Pull request";
    })());
    const tip = (x) => (x.kind === "ticket"
      ? `${x.key} ${snap?.tickets?.find((k) => k.key === x.key)?.summary ?? ""}`
      : x.kind === "linear" ? `${x.key} ${linearIssues(snap).find((k) => k.key === x.key)?.summary ?? ""}`
      : [...(snap?.mine ?? []), ...(snap?.review ?? [])].find((p) => p.url === x.url)?.title ?? x.url);
    const tab = (id, active, children, onClick, onClose, pin) => h_flex().id(id).h(28).pl(10).pr(onClose || pin ? 4 : 10).gap(6).flex_none()
      .items_center().rounded(7).cursor_pointer().max_w(240)
      .bg(active ? t.selected : t.popover).text_color(active ? t.foreground : t.muted).hover((s) => s.bg(active ? t.selected : t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .children(children)
      // Pin: dim until pinned; a pinned tab has no close button (unpin it first).
      .when(Boolean(pin), (el) => el.child(div().id(`${id}-pin`).p(2).rounded(4).tooltip(pin.on ? "Unpin" : "Pin: keep this tab open")
        .text_color(pin.on ? t.accent : t.dim).opacity(pin.on ? 1 : 0.6)
        .hover((s) => s.bg(t.raised).text_color(t.foreground).opacity(1))
        .on_click((_e, cx) => { cx.stop_propagation(); pin.toggle(cx); })
        .child(svg(ICON("pin")).size(11))))
      .when(Boolean(onClose) && !pin?.on, (el) => el.child(div().id(`${id}-x`).p(2).rounded(4).text_color(t.dim)
        .hover((s) => s.bg(t.raised).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); onClose(cx); })
        .child(svg(ICON("x")).size(11))));
    return h_flex().id("open-tabs").px(10).h(40).flex_none().gap(4).items_center().border_b(1).border_color(t.border).overflow_x_scrollbar()
      .child(tab("open-board", !this.detail, [svg(ICON("layers")).size(13), div().child("Board")], () => this.show(null)))
      .children(this.open.map((x) => tab(`open-${tabId(x)}`, Boolean(this.detail) && tabId(this.detail) === tabId(x),
        [brand(t, markOf(x), 13, t.popover), div().truncate().tooltip(tip(x)).child(label(x))],
        () => this.show(x), (cx) => this.closeTab(x, cx), { on: Boolean(x.pinned), toggle: (cx) => this.togglePin(x, cx) })))
      .child(div().flex_1())
      .when(this.open.filter((o) => !o.pinned).length > 1, (el) => el.child(div().id("close-all-tabs").px(8).h(26).flex_none()
        .flex().items_center().rounded(6).text_size(11.5).text_color(t.dim).cursor_pointer().tooltip("Close every tab that is not pinned")
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.closeUnpinned(); cx.notify(); })
        .child("Close all")))
      .when(Boolean(props()?.overlay), (el) => el.child(div().id("close-board").size(26).flex_none().flex().items_center().justify_center()
        .rounded(6).text_color(t.dim).cursor_pointer().tooltip("Close (Esc)")
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => closeOverlay(props().overlay))
        .child(svg(ICON("x")).size(14))));
  }

  holdBoard() {
    setShared(BOARD, { overlay: props()?.overlay ?? null, at: Date.now() });
  }

  async close() {
    if (this.rail || this.prMenu || shared(BOARD)?.overlay !== (props()?.overlay ?? null)) return;
    this.closeUnpinned();
    setShared(BOARD, null);
  }

  openDetail(target, cx) {
    if (this.rail) {
      const open = boardOpen();
      setShared(REQUEST, { target, at: Date.now() });
      if (!open) run("mod.open", { name: "tasks" });
      return;
    }
    else { this.openTabs([target]); cx.notify(); }
  }

  row(t, id, target, cells, menu) {
    return h_flex().id(id).px(8).h(26).flex_none().gap(8).items_center().rounded(7)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.openDetail(target, cx))
      .children(cells)
      .when(Boolean(menu), (el) => el.child(div().id(`${id}-menu`).flex_none().p(2).rounded(4).text_color(t.dim).tooltip("PR actions")
        .role("button").accessibility_label(`Actions for #${menu.number}`)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (e) => { this.menuBounds = e.bounds ?? null; })
        .on_click((_e, cx) => {
          cx.stop_propagation();
          openPrMenu(menu, this.menuBounds);
        })
        .child(svg(ICON("chevron-down")).size(12))))
      .child(div().id(`${id}-web`).flex_none().p(2).rounded(4).opacity(0.75)
        .tooltip(target.kind === "pr" ? "Open in GitHub" : target.kind === "linear" ? "Open in Linear" : "Open in Jira")
        .hover((s) => s.opacity(1).bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(target.url); })
        .child(brand(t, markOf(target), 12, t.chrome)));
  }

  // ---- Rail: the compact sidebar view ----

  renderRail(t, snap) {
    const branch = currentBranch();
    const here = forBranch(snap, branch);
    const on = integrations();
    const inProgress = on.jira ? withMoves(snap?.tickets ?? []).filter((x) => x.mine && x.category === "indeterminate") : [];
    const linearActive = on.linear ? linearIssues(snap).filter((x) => x.mine && x.category === "indeterminate") : [];
    const prsOf = (list) => (on.github ? list ?? [] : []);
    const stale = snap && Date.now() - snap.at > STALE_MS;

    // Both rail views report their drawn width, so switching between them follows the real size.
    const measure = (size, cx) => {
      const width = size.width / (settings().zoom || 1); // layout px, like COMPACT_PX
      if (Math.abs((this.railWidth ?? -1) - width) < 1) return;
      this.railWidth = width;
      cx.notify();
    };
    if (narrow(this.railWidth)) {
      const count = (n, tone, label) => v_flex().items_center().gap(1).tooltip(label)
        .child(div().text_size(12).font_medium().text_color(n ? t[tone] : t.dim).child(String(n)));
      return v_flex().id("tasks-rail").size_full().on_size_change(measure).bg(t.chrome).when(!ownColumn(), (el) => el.border_t(1).border_color(t.border))
        .pt(10).gap(8).items_center().cursor_pointer().on_click(() => run("mod.open", { name: "tasks" }))
        .child(svg(ICON("layers")).size(15).text_color(stale ? ink(t, "blocked", paper) : t.dim))
        .when(on.github, (el) => el.child(count(snap?.review.length ?? 0, "blocked", "Team PRs"))
          .child(count(snap?.mine.length ?? 0, "foreground", "My PRs")))
        .when(on.jira || on.linear, (el) => el.child(count(inProgress.length + linearActive.length, "working", "Active tickets")));
    }

    const prRow = (pr, prefix) => this.row(t, `${prefix}-${pr.url}`, { kind: "pr", url: pr.url }, [
      div().flex_none().text_color(t.dim).child(`#${pr.number}`),
      div().flex_1().min_w(0).truncate().text_color(t.foreground).child(pr.title),
      conflictChip(t, pr),
      ciBadge(t, pr, false),
    ].filter(Boolean));
    const section = (id, label, items, tone, draw, mark) => [
      this.header(t, id, label, items.length, tone, mark),
      ...(this.folded.has(id) ? [] : byNumber(items).map(draw)),
    ];

    const hereRows = [];
    if (here.ticket) {
      hereRows.push(this.row(t, "here-ticket", { kind: "ticket", key: here.ticket.key, url: here.ticket.url }, [
        div().flex_none().text_color(t.dim).child(here.ticket.key),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(here.ticket.summary),
        pill(t, here.ticket.status, CATEGORY[here.ticket.category]),
      ]));
    }
    if (here.issue) {
      hereRows.push(this.row(t, "here-issue", { kind: "linear", key: here.issue.key, url: here.issue.url }, [
        div().flex_none().text_color(t.dim).child(here.issue.key),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(here.issue.summary),
        pill(t, here.issue.status, CATEGORY[here.issue.category]),
      ]));
    }
    for (const pr of prsOf(here.prs).slice(0, 3)) {
      hereRows.push(this.row(t, `here-${pr.url}`, { kind: "pr", url: pr.url }, [
        div().flex_none().text_color(pr.branch === branch ? ink(t, "accent", paper) : t.dim).child(`#${pr.number}`),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(pr.title),
        conflictChip(t, pr),
        ciBadge(t, pr, false),
        reviewBadge(t, pr),
      ].filter(Boolean)));
    }

    const rows = [
      ...(hereRows.length
        ? [this.header(t, "rail-here", here.key ?? "This branch", hereRows.length, "accent"), ...(this.folded.has("rail-here") ? [] : hereRows)]
        : []),
      ...(on.github ? section("rail-review", "Team PRs", snap?.review ?? [], "blocked", (pr) => prRow(pr, "rv"), "github") : []),
      ...(on.github ? this.zone(t, "rail-mine-zone", section("rail-mine", "My PRs", snap?.mine ?? [], null, (pr) => prRow(pr, "mn"), "github")) : []),
      ...(on.linear ? section("rail-linear", "Active", linearActive, "working", (x) => this.row(t, `la-${x.key}`, { kind: "linear", key: x.key, url: x.url }, [
        div().flex_none().text_color(t.dim).child(x.key),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.summary),
      ]), "linear") : []),
      ...(on.jira ? section("rail-sprint", "Active", inProgress, "working", (x) => this.row(t, `sp-${x.key}`, { kind: "ticket", key: x.key, url: x.url }, [
        div().flex_none().text_color(t.dim).child(x.key),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.summary),
      ]), "jira") : []),
    ];

    return v_flex().id("tasks-rail").size_full().min_h(0).on_size_change(measure).bg(t.chrome).when(!ownColumn(), (el) => el.border_t(1).border_color(t.border)).text_size(12.5)
      .child(h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().gap(8)
        .child(div().flex_1().text_size(11.5).font_medium().text_color(t.dim).child("Tasks"))
        .child(div().id("rail-age").text_size(11).text_color(stale ? ink(t, "blocked", paper) : t.dim)
          .tooltip(snap?.errors?.join("\n") || "Refresh").cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.reload(cx))
          .child(stale ? `stale · ${age(snap)}` : age(snap)))
        .child(div().id("rail-open").text_color(t.dim).cursor_pointer().tooltip("Open the board (ctrl-shift-j)")
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("mod.open", { name: "tasks" }))
          .child(svg(ICON("layers")).size(14))))
      .child(v_flex().id("rail-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows));
  }

  // ---- Jira and GitHub rails: one side each, for the panel's Jira and GitHub tabs ----

  // Both report their drawn width, so the compact view follows the real size.
  measureRail(size, cx) {
    const width = size.width / (settings().zoom || 1); // layout px, like COMPACT_PX
    if (Math.abs((this.railWidth ?? -1) - width) < 1) return;
    this.railWidth = width;
    cx.notify();
  }

  // Under COMPACT_PX: the mark and a count per list; a click opens that side of the board.
  compactRail(t, mark, tab, counts) {
    return v_flex().id(`${mark}-rail`).size_full().on_size_change((size, cx) => this.measureRail(size, cx)).bg(t.chrome)
      .pt(10).gap(8).items_center().cursor_pointer().on_click((_e, cx) => this.openDetail({ tab }, cx))
      .child(brand(t, mark, 15, t.chrome))
      .children(counts.map(([n, tone, label]) => div().tooltip(label).role("label").accessibility_label(`${label}: ${n}`).text_size(12).font_medium()
        .text_color(n ? t[tone] : t.dim).child(String(n))));
  }

  railFrame(t, snap, mark, title, subtitle, tab, rows, empty, filter) {
    const stale = snap && Date.now() - snap.at > STALE_MS;
    return v_flex().id(`${mark}-rail`).size_full().min_h(0).on_size_change((size, cx) => this.measureRail(size, cx)).bg(t.chrome).text_size(12.5)
      .child(h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().gap(8)
        .child(brand(t, mark, 13, t.chrome))
        .child(div().flex_none().text_size(11.5).font_medium().text_color(t.muted).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(subtitle ?? ""))
        .when(Boolean(filter), (el) => el.child(filter))
        .child(div().id(`${mark}-age`).flex_none().text_size(11).text_color(stale ? ink(t, "blocked", paper) : t.dim)
          .tooltip(snap?.errors?.join("\n") || "Refresh").cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.reload(cx))
          .child(stale ? `stale · ${age(snap)}` : age(snap)))
        .child(div().id(`${mark}-open`).flex_none().text_color(t.dim).cursor_pointer().tooltip("Open the board (ctrl-shift-j)")
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.openDetail({ tab }, cx))
          .child(svg(ICON("layers")).size(14))))
      .child(v_flex().id(`${mark}-list`).flex_1().min_h(0).px(8).overflow_y_scrollbar()
        .when(!snap, (el) => el.child(div().p(8).text_color(t.dim).child("Loading…")))
        .when(Boolean(snap) && !rows.length, (el) => el.child(div().p(8).text_color(t.dim).child(empty)))
        .children(rows));
  }

  // My PRs sit on an accent-tinted backdrop, like the sidebar's locked dev workspaces (space-panel lockedZone).
  zone(t, id, rows) {
    if (!rows.length) return [];
    return [v_flex().id(id).mt(6).pb(6).flex_none().rounded(12)
      .bg(`${String(t.accent).slice(0, 7)}0d`).border_1().border_color(`${String(t.accent).slice(0, 7)}33`)
      .children(rows)];
  }

  // An empty list draws nothing, not even its header.
  railSection(t, id, label, items, tone, draw) {
    if (!items.length) return [];
    return [this.header(t, id, label, items.length, tone), ...(this.folded.has(id) ? [] : items.map(draw))];
  }

  // The sprint and backlog tickets in the board's columns, in board order, so each row has room
  // for its summary. Mine only by default; the header button switches to everyone's (remembered).
  // A column of done tickets starts folded.
  renderJiraRail(t, snap) {
    const branch = currentBranch();
    const here = forBranch(snap, branch);
    this.jiraAll ??= localStorage.getItem("jira.all") === "1";
    const all = this.jiraAll;
    const mine = withMoves(snap?.tickets ?? []).filter((x) => (all || x.mine) && x.key !== here.ticket?.key);
    const columns = [...(snap?.columns ?? []), { name: "Other", statusIds: [] }];
    const columnOf = (x) => columns.find((c) => c.statusIds.includes(x.statusId)) ?? columns[columns.length - 1];
    const groups = columns.map((c) => ({ c, items: mine.filter((x) => columnOf(x) === c) })).filter((g) => g.items.length);
    if (narrow(this.railWidth)) {
      const count = (category) => mine.filter((x) => x.category === category).length;
      return this.compactRail(t, "jira", "jira", [[count("indeterminate"), "working", "In progress"], [count("new"), "foreground", "To do"]]);
    }
    for (const g of groups) {
      const id = `jr-col-${g.c.name}`;
      if (this.seenColumns?.has(id)) continue;
      (this.seenColumns ??= new Set()).add(id);
      if (g.items.every((x) => x.category === "done")) this.folded.add(id);
    }
    const ticketRow = (prefix, withStatus) => (x) => this.row(t, `${prefix}-${x.key}`, { kind: "ticket", key: x.key, url: x.url }, [
      div().flex_none().text_color(t.dim).child(x.key),
      div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(x.epic ? `${x.summary}\nEpic: ${x.epic.summary}` : x.summary).child(x.summary),
      ...(all && !x.mine ? [div().flex_none().max_w(80).truncate().text_size(11).text_color(t.muted).child(x.assignee)] : []),
      ...(withStatus ? [pill(t, x.status, CATEGORY[x.category])] : []),
      ...(x.scope === "backlog" ? [div().flex_none().text_size(11).text_color(t.dim).child("Backlog")] : []),
    ]);
    const rows = [
      ...this.railSection(t, "jr-here", here.key ?? "This branch", here.ticket ? [here.ticket] : [], "accent", ticketRow("jh", true)),
      ...groups.flatMap((g) => this.railSection(t, `jr-col-${g.c.name}`, g.c.name, byNumber(g.items), CATEGORY[g.items[0].category], ticketRow("jc", false))),
    ];
    const filter = div().id("jira-filter").flex_none().px(7).h(20).flex().items_center().rounded(5).text_size(11)
      .bg(t.selected).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(all ? "Showing everyone's tickets. Click for mine." : "Showing my tickets. Click for everyone's.")
      .on_click((_e, cx) => {
        this.jiraAll = !all;
        localStorage.setItem("jira.all", this.jiraAll ? "1" : "0");
        cx.notify();
      })
      .child(all ? "View mine" : "View all");
    return this.railFrame(t, snap, "jira", "Jira", snap?.sprint, "jira", rows, all ? "No tickets." : "No tickets assigned to you.", filter);
  }

  // One Linear rail, like the Jira one: my issues by workflow state (everyone's with the header
  // button, remembered), done lanes folded.
  renderLinearRail(t, snap) {
    const here = forBranch(snap, currentBranch());
    this.linearAll ??= localStorage.getItem("linear.all") === "1";
    const all = this.linearAll;
    const issues = linearIssues(snap).filter((x) => (all || x.mine || x.filedByMe) && x.key !== here.issue?.key);
    const columns = [...(snap?.linear?.columns ?? []), { name: "Other", stateIds: [] }];
    const columnOf = (x) => columns.find((c) => c.stateIds.includes(x.statusId)) ?? columns[columns.length - 1];
    const groups = columns.map((c) => ({ c, items: issues.filter((x) => columnOf(x) === c) })).filter((g) => g.items.length);
    if (narrow(this.railWidth)) {
      const count = (category) => issues.filter((x) => x.category === category).length;
      return this.compactRail(t, "linear", "linear", [[count("indeterminate"), "working", "In progress"], [count("new"), "foreground", "To do"]]);
    }
    for (const g of groups) {
      const id = `lr-col-${g.c.name}`;
      if (this.seenColumns?.has(id)) continue;
      (this.seenColumns ??= new Set()).add(id);
      if (g.items.every((x) => x.category === "done")) this.folded.add(id);
    }
    const issueRow = (prefix, withStatus) => (x) => this.row(t, `${prefix}-${x.key}`, { kind: "linear", key: x.key, url: x.url }, [
      div().flex_none().text_color(t.dim).child(x.key),
      div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(x.project ? `${x.summary}\nProject: ${x.project}` : x.summary).child(x.summary),
      ...(x.filedByMe ? [div().flex_none().text_size(11).text_color(t.muted).child("Filed by you")]
        : all && !x.mine ? [div().id(`lra-${x.key}`).flex_none().tooltip(x.assignee).accessibility_label(x.assignee).child(linearAvatar(t, x.assigneePerson ?? { name: x.assignee }, 16))] : []),
      ...(withStatus ? [pill(t, x.status, CATEGORY[x.category])] : []),
      ...(x.scope === "none" ? [div().flex_none().text_size(11).text_color(t.dim).child("No cycle")] : []),
    ]);
    const rows = snap?.linear?.needsKey
      ? [v_flex().p(8).gap(8).child(div().text_color(t.muted).child("Add a Linear API key to see your issues."))
        .child(div().id("linear-add-key").px(8).h(26).flex().items_center().rounded(6).bg(t.selected).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.openDetail({ tab: "linear" }, cx)).child("Add a Linear API key"))]
      : [
        ...this.railSection(t, "lr-here", here.key ?? "This branch", here.issue ? [here.issue] : [], "accent", issueRow("lh", true)),
        ...groups.flatMap((g) => this.railSection(t, `lr-col-${g.c.name}`, g.c.name, byNumber(g.items), CATEGORY[g.items[0].category], issueRow("lc", false))),
      ];
    const filter = div().id("linear-filter").flex_none().px(7).h(20).flex().items_center().rounded(5).text_size(11)
      .bg(t.selected).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(all ? "Showing everyone's issues. Click for mine." : "Showing my issues. Click for everyone's.")
      .on_click((_e, cx) => {
        this.linearAll = !all;
        localStorage.setItem("linear.all", this.linearAll ? "1" : "0");
        cx.notify();
      })
      .child(all ? "View mine" : "View all");
    return this.railFrame(t, snap, "linear", "Linear", snap?.linear?.cycle, "linear", rows, all ? "No issues." : "No issues assigned to you.", filter);
  }

  // A rail whose integration is switched off: says so, with a way back on.
  offRail(t, source, label) {
    return v_flex().id(`${source}-off`).size_full().bg(t.chrome).p(16).gap(10).text_size(12.5)
      .child(h_flex().gap(8).items_center().child(brand(t, source, 13, t.chrome)).child(div().text_color(t.muted).child(`${label} is off`)))
      .child(div().text_color(t.dim).child(`Turn it on here or in the Tasks board's Integrations menu.`))
      .child(div().id(`${source}-turn-on`).px(10).h(26).flex().items_center().rounded(6).bg(t.selected).text_color(t.foreground)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { setEnabled(source, true); this.reload(cx); })
        .child(`Turn ${label} on`));
  }

  renderGithubRail(t, snap) {
    // Two lists only: my PRs, and other people's PRs waiting on my review. Both show each PR's review
    // state as the same icons; a request also names its author.
    const branch = currentBranch();
    const mine = snap?.mine ?? [];
    const requests = snap?.review ?? [];
    if (narrow(this.railWidth)) {
      const conflicted = mine.filter((p) => p.conflicts).length;
      return this.compactRail(t, "github", "mine", [[mine.length, conflicted ? "blocked" : "foreground", conflicted ? `My PRs, ${conflicted} with conflicts` : "My PRs"], [requests.length, "blocked", "Team PRs"]]);
    }
    const prRow = (prefix, withAuthor) => (pr) => this.row(t, `${prefix}-${pr.url}`, { kind: "pr", url: pr.url }, [
      ciBadge(t, pr, false),
      conflictChip(t, pr),
      div().flex_none().text_color(pr.branch === branch ? ink(t, "accent", paper) : t.dim).child(`#${pr.number}`),
      div().flex_1().min_w(0).truncate().text_color(pr.draft ? t.muted : t.foreground).tooltip(`${pr.repo} #${pr.number}  ${pr.title}`).child(pr.title),
      ...(withAuthor ? [authorAvatar(t, pr)] : []),
      ...(withAuthor ? [myReviewBadge(t, pr, "glyph")] : []),
      reviewBadge(t, pr),
    ].filter(Boolean));
    // One header per list, with a repo label above each repo's rows (even one repo: a PR names no repo otherwise).
    const repoLabel = (id, repo) => div().id(`${id}-repo-${repo}`).px(8).pt(6).h(22).flex_none().text_size(11).text_color(t.dim).child(repo);
    // A stack's PRs sit together under a "Stack" line, bottom (the one on dev) first, each with its
    // place ("1/3"); PRs in no stack follow.
    const stackLabel = (id, s, shown) => h_flex().id(`${id}-stack-${s.number}`).px(8).pt(4).h(20).flex_none().gap(5).items_center()
      .text_size(11).text_color(ink(t, "accent", paper)).tooltip(`GitHub stack ${s.number}: ${s.size} PRs, merged bottom up with gh stack merge`)
      .child(svg(ICON("layers")).size(11)).child(`Stack · ${s.size} PRs${shown < s.size ? ` (${shown} here)` : ""}`);
    const stackRow = (id, withAuthor) => (pr) => h_flex().id(`${id}-in-${pr.url}`).pl(8).gap(0).items_center()
      .child(div().w(2).self_stretch().my(2).rounded_full().bg(ink(t, "accent", paper)))
      .child(h_flex().w(26).flex_none().justify_end().text_size(10.5).text_color(t.dim).child(`${pr.stack.at}/${pr.stack.size}`))
      .child(div().flex_1().min_w(0).child(prRow(id, withAuthor)(pr)));
    const repoRows = (id, prs, withAuthor) => {
      const stacks = new Map();
      for (const p of prs) if (p.stack) stacks.set(p.stack.number, [...(stacks.get(p.stack.number) ?? []), p]);
      // A stack keeps its merge order inside and sorts by its lowest number among the single PRs.
      const units = [
        ...[...stacks.values()].map((group) => ({ number: Math.min(...group.map(numberOf)), group: group.sort((a, b) => a.stack.at - b.stack.at) })),
        ...prs.filter((p) => !p.stack).map((pr) => ({ number: pr.number, pr })),
      ];
      return byNumber(units).flatMap((u) => (u.group
        ? [stackLabel(id, u.group[0].stack, u.group.length), ...u.group.map(stackRow(id, withAuthor))]
        : [prRow(id, withAuthor)(u.pr)]));
    };
    const list = (id, label, prs, tone, withAuthor) => {
      if (!prs.length) return [];
      const repos = [...new Set(prs.map((p) => p.repo))].sort((a, b) => a.localeCompare(b));
      return [
        this.header(t, id, label, prs.length, tone),
        ...(this.folded.has(id) ? [] : repos.flatMap((repo) => [
          repoLabel(id, repo),
          ...repoRows(id, prs.filter((p) => p.repo === repo), withAuthor),
        ])),
      ];
    };
    const rows = [
      ...this.zone(t, "gh-mine-zone", list("gh-mine", "My PRs", mine, "blue", false)),
      ...list("gh-review", "Team PRs", requests, "blocked", true),
    ];
    return this.railFrame(t, snap, "github", "GitHub", null, "mine", rows, "No open PRs or review requests.");
  }

  // ---- Board: the full Orca-style view ----

  // The Pull requests tab: one owner's open PRs through prs.js's filters, grouped as chosen.
  prTabGroups(t, snap, cx) {
    const { data, me } = prData(this, cx);
    if (!data) return [];
    // The repo column only matters when the groups are not repos already.
    return prGroupsOf(filteredPrs(this, snap, data, me)).map((g) => ({ ...g, draw: (pr) => this.row(t, `pr-${pr.url}`, { kind: "pr", url: pr.url }, [
      div().w(52).flex_none().text_color(t.dim).child(`#${pr.number}`),
      ...(g.id.startsWith("prs-repo-") ? [] : [div().w(120).flex_none().truncate().text_color(t.muted).child(pr.repo)]),
      div().w(96).flex_none().text_color(t.dim).child(pr.ticket ?? ""),
      h_flex().w(104).flex_none().gap(4).items_center().child(ciBadge(t, pr, true)).when(Boolean(pr.conflicts), (el) => el.child(conflictChip(t, pr))),
      div().w(112).flex_none().child(reviewBadge(t, pr, true)),
      div().w(150).flex_none().child(myReviewBadge(t, pr, true)),
      div().w(90).flex_none().truncate().text_color(pr.author === me ? t.foreground : t.muted).child(pr.author === me ? "you" : pr.author),
      div().flex_1().min_w(0).truncate().text_color(pr.draft ? t.muted : t.foreground).child(pr.title),
      h_flex().flex_none().gap(4).items_center().children(labelChips(t, pr.labels, 3, `pr-${pr.url}`)),
    ].filter(Boolean), ownMenu(me, pr)) }));
  }

  renderBoard(t, snap, cx) {
    const tabs = boardTabs();
    this.tab = this.shownTab(this.tab);
    const groups = {
      prs: () => this.prTabGroups(t, snap, cx),
    }[this.tab]?.() ?? [];
    const prs = this.tab === "prs" ? groups.reduce((n, g) => n + g.items.length, 0) : null;
    const counts = { jira: snap?.tickets.filter((x) => x.mine).length, linear: snap?.linear?.issues?.filter((x) => x.mine).length, prs };
    const rows = groups.flatMap((g) => [
      this.header(t, g.id, g.label, g.items.length, g.tone),
      ...(this.folded.has(g.id) ? [] : g.items.map(g.draw)),
    ]);
    const frame = this.boardFrame(t).child(this.tabStrip(t));
    if (this.detail?.kind === "pr") return frame.child(div().flex_1().min_h(0).child(prPage(this, t, cx, this.detail.url)));
    if (this.detail?.kind === "ticket") {
      return frame.child(h_flex().flex_1().min_h(0).child(ticketDrawer(this, t, cx, this.detail.key, { full: true })));
    }
    if (this.detail?.kind === "linear") return frame.child(h_flex().flex_1().min_h(0).child(linearDrawer(this, t, cx, this.detail.key)));
    const tickets = this.tab === "jira" || this.tab === "linear";
    return frame
      .child(h_flex().px(18).pt(14).pb(4).flex_none().items_center().gap(10)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Tasks"))
        .child(div().id("tasks-status").flex_1().min_w(0).truncate().text_size(11.5).text_color(snap?.errors?.length ? ink(t, "blocked", paper) : t.dim)
          .when(Boolean(snap?.errors?.length), (el) => el.tooltip(snap.errors.join("\n")))
          .child(snap?.errors?.length ? snap.errors.join("  ·  ") : `Updated ${age(snap)}`))
        .child(div().text_size(11).text_color(t.dim).child(`${tabs.length > 1 ? `1-${tabs.length} tabs · ` : ""}/ search · r refresh · Esc`))
        .child(this.integrationsButton(t)))
      .when(Boolean(this.settingsOpen), (el) => el.child(this.integrationsPanel(t, snap)))
      .when(tabs.length > 0, (el) => el.child(h_flex().px(14).h(34).flex_none().gap(2).items_center().border_b(1).border_color(t.border)
        .children(tabs.map(([id, label], i) => h_flex().id(`tab-${id}`).px(10).h(26).gap(6).items_center().rounded(7)
          .cursor_pointer().text_color(this.tab === id ? t.foreground : t.muted)
          .when(this.tab === id, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.tab = id; cx.notify(); })
          .when(Boolean(TAB_BRAND[id]), (el) => el.child(brand(t, TAB_BRAND[id], 13, t.popover)))
          .child(label)
          .when(counts[id] != null, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(counts[id]))))
          .tooltip(`${i + 1}`)))))
      .child(h_flex().flex_1().min_h(0)
        .child(v_flex().flex_1().min_w(0).h_full().min_h(0)
          .when(!tabs.length, (el) => el.child(div().p(24).text_color(t.muted).child("Every integration is off. Turn one on in Integrations, top right.")))
          .when(this.tab === "jira" && tabs.length > 0, (el) => el.child(toolbar(this, t, snap)).child(div().flex_1().min_h(0).pt(6).child(jiraBody(this, t, snap))))
          .when(this.tab === "linear" && tabs.length > 0, (el) => el
            .when(!snap?.linear?.needsKey, (el) => el.child(linearToolbar(this, t, snap)))
            .child(div().flex_1().min_h(0).pt(6).child(linearBody(this, t, snap))))
          .when(this.tab === "prs" && tabs.length > 0, (el) => el.child(prToolbar(this, t, cx, snap)))
          .when(!tickets && tabs.length > 0, (el) => el.child(v_flex().id("board-list").flex_1().min_h(0).px(10).pb(10).overflow_y_scrollbar()
            .when(!snap, (el) => el.child(div().p(12).text_color(t.dim).child("Loading GitHub…")))
            .children(rows)))));
  }

  // ---- Integrations: the board header's menu that switches each source on or off ----

  integrationsButton(t) {
    const open = Boolean(this.settingsOpen);
    return h_flex().id("integrations-button").h(26).px(8).gap(6).flex_none().items_center().rounded(6).text_size(11.5)
      .bg(open ? t.selected : t.popover).text_color(open ? t.foreground : t.muted).border_1().border_color(open ? t.accent : t.border)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label("Integrations: switch GitHub, Jira and Linear on or off")
      .tooltip("Switch GitHub, Jira and Linear on or off")
      .on_click((_e, cx) => { this.settingsOpen = !open; cx.notify(); })
      .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(11))
      .child("Integrations");
  }

  integrationsPanel(t, snap) {
    const on = integrations();
    const toggleRow = ([id, label]) => {
      const active = on[id];
      return h_flex().id(`int-${id}`).h(30).px(10).gap(8).flex_none().items_center().rounded(8).border_1()
        .border_color(active ? t.accent : t.border).bg(active ? t.selected : t.popover).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .role("switch").accessibility_label(`${label} ${active ? "on" : "off"}`)
        .on_click((_e, cx) => {
          setEnabled(id, !active);
          this.reload(cx);
        })
        .child(brand(t, id, 14, active ? t.selected : t.popover))
        .child(div().text_size(12.5).text_color(active ? t.foreground : t.muted).child(label))
        // The switch: a track with a knob, filled when on.
        .child(h_flex().w(30).h(16).p(2).flex_none().rounded(8).bg(active ? t.accent : t.raised).border_1().border_color(active ? t.accent : t.input)
          .when(active, (el) => el.justify_end())
          .child(div().size(10).rounded(5).bg(active ? onFill(t, t.accent) : t.muted)))
        .child(div().w(22).text_size(11).text_color(active ? t.foreground : t.dim).child(active ? "On" : "Off"));
    };
    const keyRow = on.linear && snap?.linear && !snap.linear.needsKey;
    return v_flex().px(18).py(10).gap(8).flex_none().border_b(1).border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(11.5).text_color(t.dim).mr(4).child("Sources"))
        .children(INTEGRATIONS.map(toggleRow))
        .child(div().flex_1())
        .when(keyRow, (el) => el.child(div().id("linear-key-toggle").text_size(11.5).text_color(t.muted).cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.linearKeyOpen = !this.linearKeyOpen; cx.notify(); })
          .child(this.linearKeyOpen ? "Hide Linear key" : "Replace Linear API key…"))))
      .child(div().text_size(11).text_color(t.dim).child("A source that is off is not fetched, and its tab, panel and rail lists are hidden. The choice is saved."))
      .when(keyRow && Boolean(this.linearKeyOpen), (el) => el.child(keyForm(this, t, { replacing: true })));
  }

  // The board's root: focus, keys and size. The size sets the ticket drawer's width.
  boardFrame(t) {
    const close = () => props()?.overlay && closeOverlay(props().overlay);
    return v_flex().id("tasks-board").track_focus(this.handle).size_full().min_h(0).bg(t.popover).text_size(13)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_key_down((e, cx) => {
        const tabs = boardTabs();
        const i = ["1", "2", "3"].slice(0, tabs.length).indexOf(e.key);
        if (e.key === "escape" && this.searchFocused) this.handle.focus();
        else if (this.searchFocused) return;
        else if (e.key === "escape" && this.detail) this.detail = null;
        else if (e.key === "escape") close();
        else if (this.detail?.kind === "pr") return;
        else if (e.key === "/" && this.tab === "prs") this.prSearch.focus();
        else if (e.key === "/" && this.tab === "linear") this.linearSearch.focus();
        else if (e.key === "/" && this.tab === "jira") this.search.focus();
        else if (i >= 0) this.tab = tabs[i][0];
        else if (e.key === "r") this.reload(cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      });
  }

  // ---- PR actions popup (this mod opened with props.prMenu) ----

  // gh runs while the popup stays open; the popup closes on the result.
  choosePr(kind, cx) {
    const pr = this.prMenu;
    const a = PR_ACTIONS[kind];
    if (this.busy) return;
    if (a.local) { toggleOneIsEnough(pr.url); closeOverlay(props()?.overlay); return; }
    if (a.confirm && this.confirming !== kind) { this.confirming = kind; cx.notify(); return; }
    this.busy = kind;
    cx.notify();
    cx.spawn(async () => {
      try {
        await prAction(pr.url, kind);
        notify({ title: `${a.done} #${pr.number}`, body: pr.title, level: "success", timeout: 3000 });
      } catch (e) {
        notify({ title: `${a.label} failed on #${pr.number}`, body: String(e.message ?? e), level: "error" });
      }
      closeOverlay(props()?.overlay);
    });
  }

  renderPrMenu(t) {
    const pr = this.prMenu;
    const list = prActions(pr);
    return v_flex().id("pr-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (this.busy) return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choosePr(list[this.at], cx);
        else if (e.key === "escape" && this.confirming) this.confirming = null;
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(8).h(28).flex().items_center().text_size(11.5).text_color(t.dim).truncate().child(`${pr.repo} #${pr.number}  ${pr.title}`))
      .children(list.map((kind, i) => {
        const a = PR_ACTIONS[kind];
        const confirming = this.confirming === kind;
        const short = kind === "merge" ? approvalSummary(approvalSlots(pr, oneIsEnough(pr.url))) : null;
        const unapproved = short && short.verdict !== "ready";
        const danger = confirming && (kind === "close" || unapproved);
        const tone = danger ? ink(t, "blocked", t.popover) : null;
        const confirmText = unapproved ? `Confirm: merge with ${short.word === "changes" ? "changes requested" : `${short.word} approvals`}` : `Confirm: ${a.label.toLowerCase()} #${pr.number}`;
        const label = this.busy === kind ? `${a.busy}…` : confirming ? confirmText
          : a.undo && oneIsEnough(pr.url) ? a.undo : a.label;
        return h_flex().id(`pm-${kind}`).h(31).px(8).gap(9).rounded(7).items_center()
          .text_color(tone ?? t.foreground)
          .when(i === this.at || confirming, (el) => el.bg(t.selected))
          .when(Boolean(this.busy) && this.busy !== kind, (el) => el.opacity(0.5))
          .when(!this.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.at = i; this.choosePr(kind, cx); }))
          .child(svg(ICON(this.busy === kind ? "spinner" : a.icon)).size(14).flex_none().text_color(tone ?? t.muted))
          .child(div().flex_1().truncate().child(label));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.prMenu) return this.renderPrMenu(t);
    // A workspace switch shows that workspace's snapshot, and fetches it when it has none yet.
    if (showRoot()) this.poll?.(cx);
    const snap = snapshot();
    const request = this.rail ? null : shared(REQUEST);
    if (request && request.at > this.seenRequest) {
      this.seenRequest = request.at;
      this.takeRequest(request.target);
    }
    paper = this.rail ? t.chrome : t.popover;
    if (!this.rail) return this.renderBoard(t, snap, cx);
    const side = props()?.rail;
    const on = integrations();
    if (side === "linear") return on.linear ? this.renderLinearRail(t, snap) : this.offRail(t, "linear", "Linear");
    if (side === "jira") return on.jira ? this.renderJiraRail(t, snap) : this.offRail(t, "jira", "Jira");
    if (side === "github") return on.github ? this.renderGithubRail(t, snap) : this.offRail(t, "github", "GitHub");
    return this.renderRail(t, snap);
  }
}
