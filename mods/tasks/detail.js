// Orca-style detail views: a Jira ticket drawer beside the board, and a full PR page.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, run, notify, home, settings, closeOverlay, props, shared, setShared } from "herdr";
import { withMoves, snapshot, refresh, PR_CHANGED } from "./data.js";
import { openPrMenu } from "./pr-menu.js";
import { reviewOfPage } from "./approvals.js";
import { fetchIssue, postComment, fetchPr, fetchDiff, diffRows, ago, branchName, agentPrompt,
  threadCode, suggestionMarkdown, threadLines, placeThreads,
  commentOnPr, replyToThread, setResolved, setViewed, deleteDraft, commentOnLine, submitReview } from "./detail-data.js";
import { startSpec } from "./start.js";
import { ink, onFill } from "./colors.js";
import { brand, JIRA, GITHUB, brandColor } from "./brand.js";
import { downloadImages, richMarkdown, imageGallery } from "./images.js";

// A name from workspace-chrome, or a full asset path (the brand marks).
const ICON = (name) => (name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`);
const CATEGORY_TONE = { indeterminate: "working", done: "done", new: "muted" };

// ---- Loading: one cache entry per ticket or PR, kept while the board is open ----

export function load(view, cx, id, fetcher) {
  const entry = view.details.get(id);
  if (entry && !entry.stale) return entry;
  const next = { loading: true, data: entry?.data ?? null, error: null };
  view.details.set(id, next);
  cx.spawn(async (cx) => {
    try { next.data = await fetcher(); } catch (e) { next.error = String(e.message ?? e); }
    next.loading = false;
    cx.notify();
    // The text shows first; each image draws as its download lands.
    await downloadImages(next.data?.images ?? [], () => cx.notify());
  });
  return next;
}

// ---- Start workspace (shared with start.mjs through start.js) ----

// A new dev workspace goes into the root workspace you are in, in that root's folder. Its root
// waits in shared("space.pending") until the space appears (space-tabs applies it).
function startWorkspace(item) {
  const active = spaces().find((s) => s.active);
  const root = (shared("roots") ?? []).find((r) => r.id === (shared("space.root") ?? {})[active?.id]);
  const spec = startSpec(item, root?.folder ?? `${home()}\\Desktop\\dev`);
  const existing = spaces().find((s) => s.name === spec.name);
  if (existing) run("space.select", { id: existing.id });
  else {
    // The new dev workspace's card shows where it came from: the Jira or the GitHub mark.
    setShared("space.pending", { before: spaces().map((s) => s.id), root: root?.id ?? null, icon: item.kind === "pr" ? "github" : "jira", at: Date.now() });
    run("space.new", spec);
  }
  if (props()?.overlay) closeOverlay(props().overlay);
}

// ---- Small parts ----

const button = (t, id, label, onClick, { primary = false, icon = null, disabled = false } = {}) =>
  h_flex().id(id).h(30).px(12).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
    .bg(primary ? t.solid : t.surface).text_color(primary ? t.solid_foreground : t.foreground)
    .border_1().border_color(primary ? t.solid : t.border)
    .when(disabled, (el) => el.opacity(0.5))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((e, cx) => { cx.stop_propagation(); onClick(cx); cx.notify(); }))
    .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(13)))
    .child(label);

const action = (t, id, label, icon, onClick, tint) =>
  h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).text_size(12).text_color(t.muted)
    .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => onClick(cx))
    .child(svg(ICON(icon)).size(13).flex_none().when(Boolean(tint), (el) => el.text_color(tint)))
    .child(div().truncate().child(label));

function copy(cx, text, what) {
  cx.write_to_clipboard(text);
  notify({ title: `Copied ${what}`, body: text.length > 90 ? `${text.slice(0, 90)}…` : text, level: "success", timeout: 2500 });
}


// GitHub labels in GitHub's colours; `max` keeps a list row short (the rest count as "+n").
export function labelChips(t, labels = [], max = Infinity, key = "") {
  const shown = labels.slice(0, max);
  return [
    ...shown.map((l) => div().flex_none().px(6).h(18).rounded(9).flex().items_center().text_size(11).font_medium()
      .bg(`#${l.color}`).text_color(onFill(t, `#${l.color}`)).child(l.name)),
    ...(labels.length > shown.length ? [div().id(`lbl-more-${key}`).flex_none().text_size(11).text_color(t.dim)
      .tooltip(labels.slice(max).map((l) => l.name).join(", ")).child(`+${labels.length - shown.length}`)] : []),
  ];
}

const pill = (t, label, tone) =>
  div().flex_none().px(7).h(20).rounded(10).flex().items_center().text_size(11.5).font_medium()
    .bg(t[tone] ?? t.muted).text_color(onFill(t, t[tone] ?? t.muted)).child(label);

// ---- Jira ticket drawer ----

// full: the ticket fills its own tab; otherwise it is a drawer beside the board.
export function ticketDrawer(view, t, cx, key, { full = false } = {}) {
  const entry = load(view, cx, `jira:${key}`, () => fetchIssue(key));
  const snap = snapshot();
  const base = entry.data;
  const shell = (full ? v_flex().id("drawer").flex_1().min_w(0) : v_flex().id("drawer").w(0.58 * (view.size?.width ?? 1400)).flex_none().border_l(1))
    .h_full().min_h(0).bg(t.popover).border_color(t.border);
  if (!base) {
    return shell.child(h_flex().p(16).justify_between()
      .child(div().text_color(entry.error ? ink(t, "blocked", t.popover) : t.dim).child(entry.error ?? `Loading ${key}…`))
      .child(closeX(view, t)));
  }
  const issue = withMoves([base])[0];
  const url = issue.url;
  const login = snap?.mine?.[0]?.author ?? "";
  const here = (snap?.columns ?? []).find((c) => c.statusIds.includes(issue.statusId))?.name;
  const picking = view.picking === `drawer-${key}`;
  // The body column: the drawer less the 220 px action column and the 16 px side padding.
  const textWidth = Math.max(200, (full ? 1 : 0.58) * (view.size?.width ?? 1400) - 220 - 40);

  const header = v_flex().px(16).pt(12).pb(10).gap(6).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.dim)
      .child(brand(t, "jira", 13, t.popover))
      .child(div().text_color(t.muted).child(issue.key)).child(div().child(issue.assignee))
      .child(div().child(issue.project)).child(div().child(ago(issue.updated)))
      .child(div().flex_1())
      .child(button(t, "start-ticket", "Start workspace", () => startWorkspace({ kind: "ticket", key, summary: issue.summary, url }), { primary: true, icon: "chevron-right" }))
      .child(closeX(view, t)))
    .child(div().text_size(18).font_semibold().text_color(t.foreground).child(issue.summary))
    .child(h_flex().gap(8).items_center().pt(4)
      .child(h_flex().id("drawer-status").h(28).px(10).gap(6).items_center().rounded(7).cursor_pointer()
        .bg(t[CATEGORY_TONE[issue.category]] ?? t.muted).text_color(onFill(t, t[CATEGORY_TONE[issue.category]] ?? t.muted))
        .hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => { view.picking = picking ? null : `drawer-${key}`; cx.notify(); })
        .child(div().font_medium().child(issue.moving ? `${issue.status} …` : issue.status))
        .child(svg(ICON("chevron-down")).size(11)))
      .child(div().text_size(12).text_color(issue.priority.startsWith("High") ? ink(t, "blocked", t.popover) : t.muted).child(issue.priority))
      .child(div().px(10).h(28).flex().items_center().rounded(7).border_1().border_color(t.border).text_size(12.5).child(issue.assignee))
      .children(issue.labels.map((l) => div().px(8).h(22).flex().items_center().rounded(11).bg(t.raised).text_size(11).text_color(t.muted).child(l))))
    .when(picking, (el) => el.child(h_flex().gap(4).flex_wrap().pt(4)
      .child(div().text_size(11).text_color(t.dim).mr(4).child("Move to"))
      .children((snap?.columns ?? []).filter((c) => c.name !== here).map((c) =>
        div().id(`dmv-${c.name}`).h(24).px(9).flex().items_center().rounded(12).border_1().border_color(t.border).text_size(11.5)
          .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { view.picking = null; view.move(issue, c, cx); })
          .child(c.name)))));

  const body = v_flex().id("drawer-body").flex_1().min_w(0).min_h(0).px(16).py(12).gap(14).overflow_y_scrollbar()
    .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
      .child(div().text_color(t.muted).font_medium().child(issue.type))
      .child(div().child(`${issue.project} · ${issue.reporter ? `reported by ${issue.reporter}` : ""}`))
      .when(Boolean(issue.epic), (el) => el.child(div().truncate().child(`· ${issue.epic.summary}`))))
    .child(div().text_size(13).text_color(t.foreground).child(richMarkdown(t, `desc-${key}`, issue.description, "jira", textWidth)))
    .when((issue.attachments ?? []).length > 0, (el) => el
      .child(div().text_size(12).font_medium().text_color(t.dim).pt(6).child(`Attachments ${issue.attachments.length}`))
      .child(imageGallery(t, `att-${key}`, "jira", issue.attachments, textWidth)))
    .child(div().text_size(12).font_medium().text_color(t.dim).pt(6).child(`Comments ${issue.comments.length}`))
    .children(issue.comments.map((c) => v_flex().gap(4).p(10).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(8).text_size(11.5).child(div().font_medium().text_color(t.foreground).child(c.author)).child(div().text_color(t.dim).child(ago(c.created))))
      .child(div().text_size(12.5).text_color(t.foreground).child(richMarkdown(t, `cm-${c.id}`, c.body, "jira", textWidth - 22)))));

  const side = v_flex().w(220).flex_none().h_full().px(8).py(12).gap(2).border_l(1).border_color(t.border)
    .child(action(t, "a-open", "Open in Jira", JIRA, (cx) => cx.open_url(url), brandColor(t, "jira", t.popover)))
    .child(action(t, "a-url", "Copy URL", "file-text", (cx) => copy(cx, url, "URL")))
    .child(action(t, "a-key", "Copy key", "file-text", (cx) => copy(cx, key, "key")))
    .child(action(t, "a-branch", "Copy suggested branch name", "git-branch", (cx) => copy(cx, branchName(issue, login), "branch name")))
    .child(action(t, "a-prompt", "Copy prompt", "square-pen", (cx) => copy(cx, agentPrompt(issue, url), "prompt")));

  const sending = view.commentBusy === key;
  const composer = h_flex().p(10).gap(8).flex_none().items_end().border_t(1).border_color(t.border)
    .child(div().flex_1().min_w(0).child(Textarea.new(view.comment).w_full().text_size(12.5)))
    .child(button(t, "comment-send", sending ? "Sending…" : "Comment", (cx) => {
      const text = view.comment.value().trim();
      if (!text) return;
      view.commentBusy = key;
      cx.spawn(async (cx) => {
        try {
          await postComment(key, text);
          view.comment.set_value("");
          view.details.get(`jira:${key}`).stale = true;
        } catch (e) {
          notify({ title: `Comment not posted on ${key}`, body: String(e.message ?? e), level: "error" });
        }
        view.commentBusy = null;
        cx.notify();
      });
    }, { disabled: sending }));

  return shell.child(header).child(h_flex().flex_1().min_h(0).child(body).child(side)).child(composer);
}

function closeX(view, t) {
  return div().id("drawer-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().tooltip("Close this tab")
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { if (view.closeTab && view.detail) view.closeTab(view.detail, cx); else { view.detail = null; cx.notify(); } })
    .child(svg(ICON("x")).size(14));
}

// ---- PR page ----

const CHECK = {
  SUCCESS: ["✓", "Successful", "done"], NEUTRAL: ["○", "Neutral", "dim"], SKIPPED: ["○", "Skipped", "dim"],
  FAILURE: ["✗", "Failed", "blocked"], ERROR: ["✗", "Error", "blocked"], CANCELLED: ["⊘", "Cancelled", "dim"],
  TIMED_OUT: ["✗", "Timed out", "blocked"], ACTION_REQUIRED: ["!", "Action required", "blocked"],
  PENDING: ["●", "Running", "working"], IN_PROGRESS: ["●", "Running", "working"], QUEUED: ["●", "Queued", "working"],
};
const checkOf = (c) => ({
  name: c.workflowName && c.name ? `${c.workflowName} / ${c.name}` : c.name ?? c.context ?? "check",
  state: c.conclusion || (c.status && c.status !== "COMPLETED" ? c.status : null) || c.state || "PENDING",
  url: c.detailsUrl ?? c.targetUrl ?? null,
});
const REVIEW_STATE = { APPROVED: ["Approved", "done"], CHANGES_REQUESTED: ["Changes requested", "blocked"], COMMENTED: ["Commented", "muted"], DISMISSED: ["Dismissed", "dim"] };

export function prPage(view, t, cx, url) {
  // An action from the PR menu (another overlay) reloads the page it changed.
  const changed = shared(PR_CHANGED);
  if (changed && changed.at > (view.prChangeSeen ?? 0)) {
    view.prChangeSeen = changed.at;
    const old = view.details.get(`pr:${changed.url}`);
    if (old) old.stale = true;
  }
  if (view.lineTarget && view.lineTarget.url !== url) view.lineTarget = null; // a box belongs to one PR
  const entry = load(view, cx, `pr:${url}`, () => fetchPr(url));
  // The diff loads beside the PR, so Files changed is ready when it is opened.
  load(view, cx, `diff:${url}`, () => fetchDiff(url));
  const pr = entry.data;
  const back = h_flex().id("pr-back").gap(6).items_center().text_color(t.muted).cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => { view.detail = null; cx.notify(); })
    .child(svg(ICON("chevron-left")).size(13)).child("Pull requests");
  if (!pr) {
    return v_flex().size_full().p(18).gap(12).child(back)
      .child(div().text_color(entry.error ? ink(t, "blocked", t.popover) : t.dim).child(entry.error ?? "Loading the pull request…"));
  }
  const checks = (pr.statusCheckRollup ?? []).map(checkOf);
  const passing = checks.filter((c) => ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.state)).length;
  const failing = checks.filter((c) => (CHECK[c.state]?.[2] ?? "") === "blocked").length;
  const state = pr.state === "MERGED" ? ["Merged", "accent"] : pr.state === "CLOSED" ? ["Closed", "blocked"] : pr.isDraft ? ["Draft", "muted"] : ["Open", "done"];
  const tab = view.prTab ?? "conversation";
  const me = snapshot()?.ghMe;
  const openCount = openThreads(pr.threads ?? []);
  const drafts = pr.pending?.drafts ?? [];
  const tabs = [["conversation", "Conversation", openCount || null], ["checks", "Checks", checks.length], ["files", "Files changed", pr.files.length]];

  const head = v_flex().px(22).pt(14).pb(0).gap(10).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().gap(10).items_center().text_size(12.5)
      .child(back).child(brand(t, "github", 14)).child(div().text_color(t.dim).child(`${pr.repo}  ·  #${pr.number}`)).child(div().flex_1())
      .child(action(t, "pr-copy", "Copy URL", "file-text", (cx) => copy(cx, pr.url, "URL")))
      .child(action(t, "pr-open", "Open in GitHub", GITHUB, (cx) => cx.open_url(pr.url), brandColor(t, "github"))))
    .child(h_flex().gap(16).items_start()
      .child(div().flex_1().min_w(0).text_size(20).font_semibold().text_color(t.foreground)
        .child(`${pr.title}  `).child(div().text_color(t.dim).child(`#${pr.number}`)))
      .when(pr.state === "OPEN" && Boolean(me) && pr.author?.login === me, (el) => el.child(button(t, "pr-actions", "Actions", () => openPrMenu({
        url: pr.url, number: pr.number, repo: pr.repo, title: pr.title, draft: pr.isDraft, ...reviewOfPage(pr),
      }, view.actionsBounds), { icon: "chevron-down" }).on_mouse_down("left", (e) => { view.actionsBounds = e.bounds ?? null; })))
      .when(pr.state === "OPEN", (el) => el.child(button(t, "pr-review", drafts.length ? `Finish review (${drafts.length})` : "Review",
        () => { view.reviewOpen = view.reviewOpen === url ? null : url; }, { icon: "chevron-down" })))
      .child(button(t, "start-pr", "Start workspace", () => startWorkspace({
        kind: "pr", url: pr.url, number: pr.number, title: pr.title, branch: pr.headRefName, base: pr.baseRefName,
        repo: pr.repo.split("/")[1] ?? pr.repo,
      }), { primary: true, icon: "chevron-right" })))
    .child(h_flex().gap(8).items_center().text_size(12)
      .child(pill(t, state[0], state[1]))
      .when(pr.state === "OPEN" && pr.mergeable === "CONFLICTING", (el) => el.child(pill(t, "Conflicts", "blocked")
        .id("pr-conflicts").tooltip("Merge conflicts with the base branch: rebase or merge it before it can merge")))
      .child(div().font_medium().text_color(t.foreground).child(pr.author?.login ?? ""))
      .children(labelChips(t, pr.labels))
      .child(div().px(6).h(20).flex().items_center().rounded(5).bg(t.raised).text_color(t.muted).child(pr.baseRefName))
      .child(div().text_color(t.dim).child("←"))
      .child(div().px(6).h(20).flex().items_center().rounded(5).bg(t.raised).text_color(t.muted).child(pr.headRefName))
      .child(div().text_color(t.dim).child(`·  updated ${ago(pr.updatedAt)}  ·  +${pr.additions} −${pr.deletions}`)))
    .child(h_flex().gap(4).children(tabs.map(([id, label, count]) => h_flex().id(`prt-${id}`).px(10).h(34).gap(6).items_center()
      .cursor_pointer().text_color(tab === id ? t.foreground : t.muted)
      .when(tab === id, (el) => el.border_b(2).border_color(t.accent))
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { view.prTab = id; cx.notify(); })
      .child(label)
      .when(count != null, (el) => el.child(div().px(5).rounded(8).bg(t.raised).text_size(11).text_color(t.dim).child(String(count)))))));

  const content = tab === "checks" ? checksTab(t, checks, passing, failing)
    : tab === "files" ? filesTab(view, t, cx, pr, url)
    : conversationTab(view, t, cx, pr, url, checks, passing, failing);
  return v_flex().id("pr-page").size_full().min_h(0).child(head)
    .when(view.reviewOpen === url && pr.state === "OPEN", (el) => el.child(reviewPanel(view, t, pr, url, me)))
    .child(div().flex_1().min_h(0).child(content));
}

// ---- Review actions ----

// Runs one GitHub action at a time on the board, then reloads the PR page and the PR lists.
function ghRun(view, cx, url, label, fn, after) {
  if (view.ghBusy) return;
  view.ghBusy = label;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await fn();
      after?.();
      const entry = view.details.get(`pr:${url}`);
      if (entry) entry.stale = true;
      refresh({ force: true }).catch(() => {});
    } catch (e) {
      notify({ title: `${label} failed`, body: String(e.message ?? e).slice(0, 300), level: "error" });
    }
    view.ghBusy = null;
    cx.notify();
  });
}

// Comment, Approve or Request changes, with my pending line comments. The PR's author can only comment.
function reviewPanel(view, t, pr, url, me) {
  const drafts = pr.pending?.drafts ?? [];
  const busy = Boolean(view.ghBusy);
  const submit = (event, label) => (cx) => ghRun(view, cx, url, label, () => submitReview(pr, event, view.ghReview.value().trim()),
    () => { view.ghReview.set_value(""); view.reviewOpen = null; });
  return v_flex().px(22).py(12).gap(8).flex_none().border_b(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center().text_size(12)
      .child(div().font_medium().text_color(t.foreground).child("Finish your review"))
      .child(div().text_color(t.dim).child(drafts.length ? `${drafts.length} pending line comment${drafts.length === 1 ? "" : "s"} go with it` : "No pending line comments")))
    .child(Textarea.new(view.ghReview).w_full().text_size(12.5))
    .child(h_flex().gap(8).items_center()
      .child(button(t, "rv-comment", view.ghBusy === "Comment review" ? "Submitting…" : "Comment", submit("COMMENT", "Comment review"), { disabled: busy }))
      .when(pr.author?.login !== me, (el) => el
        .child(button(t, "rv-approve", view.ghBusy === "Approve" ? "Approving…" : "Approve", submit("APPROVE", "Approve"), { primary: true, disabled: busy }))
        .child(button(t, "rv-changes", view.ghBusy === "Request changes" ? "Submitting…" : "Request changes", submit("REQUEST_CHANGES", "Request changes"), { disabled: busy })))
      .child(div().flex_1())
      .child(button(t, "rv-close", "Close", () => { view.reviewOpen = null; })));
}

// The selected lines' text on their side of the diff, for a suggestion block.
function targetLines(rows, target) {
  const left = target.side === "LEFT";
  const from = target.startLine ?? target.line;
  return rows.filter((r) => !r.thread && (left ? r.kind !== "+" && r.old >= from && r.old <= target.line
    : r.kind !== "-" && r.number >= from && r.number <= target.line)).map((r) => r.text === " " ? "" : r.text);
}

const lineLabel = (x) => {
  const end = x.line ?? x.originalLine;
  const start = x.startLine ?? end;
  return end == null ? "" : start !== end ? `lines ${start}–${end}` : `line ${end}`;
};

// The box for the selected line, thread or draft: in Files changed under the diff, in Conversation
// inside the thread's card. view.lineTarget is { kind: "line" | "reply" | "draft", ... }.
function composer(view, t, cx, pr, url, rows = []) {
  const target = view.lineTarget;
  const busy = Boolean(view.ghBusy);
  const text = () => view.ghLine.value().trim();
  const done = () => { view.ghLine.set_value(""); view.lineTarget = null; };
  const cancel = button(t, "cm-cancel", "Cancel", () => { view.lineTarget = null; });
  const box = (title, buttons, withText = true) => v_flex().p(10).gap(8).flex_none().border_t(1).border_color(t.border).bg(t.surface)
    .child(div().text_size(12).font_medium().text_color(t.foreground).child(title))
    .when(withText, (el) => el.child(Textarea.new(view.ghLine).w_full().text_size(12.5)))
    .child(h_flex().gap(8).items_center().children(buttons).child(div().flex_1()).child(cancel));
  if (target.kind === "draft") {
    const d = target.thread;
    return box(`Your pending comment on ${d.path} ${lineLabel(d)}`, [
      button(t, "cm-delete", view.ghBusy === "Delete draft" ? "Deleting…" : "Delete draft",
        (cx) => ghRun(view, cx, url, "Delete draft", () => deleteDraft(d), done), { disabled: busy }),
    ], false);
  }
  if (target.kind === "reply") {
    const th = target.thread;
    const resolve = th.isResolved ? th.viewerCanUnresolve : th.viewerCanResolve;
    return box(`Reply to ${th.comments[0]?.author?.login ?? ""} on ${th.path} ${lineLabel(th)}`, [
      button(t, "cm-reply", view.ghBusy === "Reply" ? "Sending…" : "Reply", (cx) => {
        if (text()) ghRun(view, cx, url, "Reply", () => replyToThread(th, text()), done);
      }, { primary: true, disabled: busy }),
      ...(resolve ? [button(t, "cm-resolve", th.isResolved ? "Unresolve" : text() ? "Reply and resolve" : "Resolve", (cx) => {
        const body = text();
        ghRun(view, cx, url, th.isResolved ? "Unresolve" : "Resolve", async () => {
          if (body) await replyToThread(th, body);
          await setResolved(th, !th.isResolved);
        }, done);
      }, { disabled: busy })] : []),
    ]);
  }
  const range = lineLabel(target);
  return box(`Comment on ${target.path} ${range}${target.side === "LEFT" ? " (old code)" : ""}`, [
    button(t, "cm-add", view.ghBusy === "Add to review" ? "Adding…" : "Add to review", (cx) => {
      if (text()) ghRun(view, cx, url, "Add to review", () => commentOnLine(pr, target, text()), done);
    }, { primary: true, disabled: busy }),
    ...(pr.pending ? [] : [button(t, "cm-now", view.ghBusy === "Comment now" ? "Sending…" : "Comment now", (cx) => {
      if (text()) ghRun(view, cx, url, "Comment now", () => commentOnLine(pr, target, text(), { now: true }), done);
    }, { disabled: busy })]),
    ...(target.side === "RIGHT" && rows.length ? [button(t, "cm-suggest", "Suggest change", () => {
      const lines = targetLines(rows, target).join("\n");
      const now = view.ghLine.value().trimEnd();
      view.ghLine.set_value(`${now ? `${now}\n\n` : ""}\`\`\`suggestion\n${lines}\n\`\`\``);
      view.ghLine.focus();
    }, { icon: "square-pen" })] : []),
  ]);
}

function checkRow(t, c, i, bg) {
  const [glyph, word, tone] = CHECK[c.state] ?? ["●", c.state, "dim"];
  // A cancelled check is plain dim grey: ink() would lighten it toward the foreground.
  const cancelled = c.state === "CANCELLED";
  const color = cancelled ? t.dim : ink(t, tone, bg);
  return h_flex().id(`chk-${i}`).px(12).h(34).gap(10).items_center().border_b(1).border_color(t.border)
    .when(Boolean(c.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.open_url(c.url)))
    .child(div().w(14).text_color(color).child(glyph))
    .child(div().flex_1().min_w(0).truncate().text_color(cancelled ? t.dim : t.foreground).child(c.name))
    .child(div().text_size(11.5).text_color(color).child(word));
}

// A cancelled check is neither failing nor running (usually a newer run superseded it): it is
// counted on its own and does not turn the line red.
function summaryLine(t, checks, passing, failing, bg) {
  const cancelled = checks.filter((c) => c.state === "CANCELLED").length;
  const running = checks.length - passing - failing - cancelled;
  const tone = failing ? "blocked" : running ? "working" : "done";
  const parts = [failing && `${failing} failing`, running && `${running} running`, `${passing} passing`].filter(Boolean);
  const text = !checks.length ? "No checks" : !failing && !running && !cancelled ? "All checks passing" : parts.join(", ");
  return h_flex().font_medium().text_color(checks.length ? ink(t, tone, bg) : t.dim).child(text)
    .when(cancelled > 0, (el) => el.child(div().text_color(t.dim).child(`, ${cancelled} cancelled`)));
}

function checksTab(t, checks, passing, failing) {
  return v_flex().id("checks").size_full().min_h(0).p(18).gap(10).overflow_y_scrollbar()
    .child(summaryLine(t, checks, passing, failing, t.popover))
    .child(v_flex().rounded(8).border_1().border_color(t.border).overflow_hidden().children(checks.map((c, i) => checkRow(t, c, i, t.popover))));
}

function conversationTab(view, t, cx, pr, url, checks, passing, failing) {
  // The event column: the page less its 18 px padding, the 300 px side column, the gap and card padding.
  const textWidth = Math.max(200, (view.size?.width ?? 1400) - 36 - 300 - 16 - 26);
  const events = [
    { who: pr.author?.login, at: pr.updatedAt, body: pr.body || "*No description provided.*", id: "body" },
    ...(pr.latestReviews ?? []).filter((r) => r.body).map((r, i) => ({ who: r.author?.login, at: r.submittedAt, body: r.body, id: `rv${i}`, state: r.state })),
    ...(pr.comments ?? []).map((c, i) => ({ who: c.author?.login, at: c.createdAt, body: c.body, id: `cm${i}` })),
  ];
  const card = (e) => v_flex().rounded(8).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().px(12).h(34).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().font_medium().text_color(t.foreground).child(e.who ?? ""))
      .when(Boolean(e.state), (el) => el.child(div().text_color(ink(t, REVIEW_STATE[e.state]?.[1] ?? "muted", t.surface)).child(REVIEW_STATE[e.state]?.[0] ?? e.state)))
      .child(div().text_color(t.dim).child(ago(e.at))))
    .child(div().p(12).text_size(13).text_color(t.foreground).child(richMarkdown(t, `pr-${e.id}`, e.body, "github", textWidth)));

  const reviewers = [
    ...(pr.latestReviews ?? []).map((r) => ({ who: r.author?.login, state: REVIEW_STATE[r.state] ?? [r.state, "muted"] })),
    ...(pr.reviewRequests ?? []).map((r) => ({ who: r.login ?? r.name ?? r.slug, state: ["Requested", "dim"] })),
  ];
  const side = v_flex().w(300).flex_none().gap(14)
    .child(v_flex().gap(6).p(12).rounded(8).border_1().border_color(t.border)
      .child(div().text_size(11).font_medium().text_color(t.dim).child("REVIEWERS"))
      .when(!reviewers.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No reviewers")))
      .children(reviewers.map((r) => h_flex().gap(8).items_center().text_size(12.5)
        .child(div().flex_1().truncate().text_color(t.foreground).child(r.who ?? ""))
        .child(div().text_size(11.5).text_color(ink(t, r.state[1], t.popover)).child(r.state[0])))))
    .child(v_flex().gap(6).p(12).rounded(8).border_1().border_color(t.border)
      .child(h_flex().items_center().child(div().flex_1().text_size(11).font_medium().text_color(t.dim).child("CHECKS")))
      .child(summaryLine(t, checks, passing, failing, t.popover))
      .child(v_flex().gap(0).children(checks.slice(0, 12).map((c, i) => checkRow(t, c, `s${i}`, t.popover))))
      .when(checks.length > 12, (el) => el.child(div().id("more-checks").text_size(11.5).text_color(t.muted).cursor_pointer()
        .on_click((_e, cx) => { view.prTab = "checks"; cx.notify(); }).child(`All ${checks.length} checks →`))));

  // Comments left on code lines, open ones first; each opens its line in Files changed.
  const threads = [...(pr.threads ?? [])].sort((a, b) => Number(a.isResolved) - Number(b.isResolved));
  const busy = Boolean(view.ghBusy);
  const targeted = (th) => view.lineTarget?.thread?.gid === th.gid && view.prTab !== "files";
  const threadActions = (th) => h_flex().px(12).py(6).gap(8).border_t(1).border_color(t.border)
    .child(button(t, `rp-${th.id}`, "Reply", () => { view.lineTarget = { kind: "reply", thread: th, url }; view.ghLine.focus(); }))
    .when(th.isResolved ? th.viewerCanUnresolve : th.viewerCanResolve, (el) => el.child(button(t, `rs-${th.id}`, th.isResolved ? "Unresolve" : "Resolve",
      (cx) => ghRun(view, cx, url, th.isResolved ? "Unresolve" : "Resolve", () => setResolved(th, !th.isResolved)), { disabled: busy })));
  const threadCard = (th) => v_flex().rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden().when(th.isResolved && !targeted(th), (el) => el.opacity(0.7))
    .child(h_flex().id(`thl-${th.id}`).px(12).h(34).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
      .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Show it in Files changed")
      .on_click((_e, cx) => { view.prFile = th.path; view.prTab = "files"; cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground)
        .child(`${th.path}${(th.line ?? th.originalLine) != null ? `:${th.line ?? th.originalLine}` : ""}`))
      .when(th.isOutdated, (el) => el.child(div().text_color(t.dim).child("Outdated")))
      .child(div().text_color(ink(t, th.isResolved ? "done" : "working", t.surface)).child(th.isResolved ? "Resolved" : "Open")))
    .child(v_flex().px(12).py(6).bg(t.background).font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .children(threadCode(th).map((l) => div().whitespace_nowrap().truncate().child(l || " "))))
    .children(th.comments.map((c, i) => v_flex().p(12).gap(6).border_t(1).border_color(t.border)
      .child(h_flex().gap(8).text_size(12).child(div().font_medium().text_color(t.foreground).child(c.author?.login ?? ""))
        .child(div().text_color(t.dim).child(ago(c.createdAt))))
      .child(div().text_size(13).text_color(t.foreground).child(richMarkdown(t, `pr-${th.id}-${i}`, suggestionMarkdown(c.body, th), "github", textWidth)))))
    .child(targeted(th) ? composer(view, t, cx, pr, url) : threadActions(th));

  // My pending review's line comments: GitHub shows them to nobody until the review is submitted.
  const drafts = pr.pending?.drafts ?? [];
  const draftCard = (d) => v_flex().rounded(8).border_1().border_color(ink(t, "working", t.surface)).bg(t.surface).overflow_hidden()
    .child(h_flex().id(`dl-${d.id}`).px(12).h(34).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
      .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Show it in Files changed")
      .on_click((_e, cx) => { view.prFile = d.path; view.prTab = "files"; cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(`${d.path} ${lineLabel(d)}`))
      .child(div().text_color(ink(t, "working", t.surface)).child("Pending")))
    .child(div().p(12).text_size(13).text_color(t.foreground).child(richMarkdown(t, `pd-${d.gid}`, suggestionMarkdown(d.comments[0].body, d), "github", textWidth)))
    .child(h_flex().px(12).py(6).border_t(1).border_color(t.border)
      .child(button(t, `dd-${d.id}`, "Delete draft", (cx) => ghRun(view, cx, url, "Delete draft", () => deleteDraft(d)), { disabled: busy })));

  const sending = view.ghBusy === "Comment";
  const prComposer = v_flex().gap(8).p(12).rounded(8).border_1().border_color(t.border).bg(t.surface)
    .child(Textarea.new(view.ghComment).w_full().text_size(12.5))
    .child(h_flex().gap(8).child(div().flex_1())
      .child(button(t, "pc-send", sending ? "Sending…" : "Comment", (cx) => {
        const body = view.ghComment.value().trim();
        if (body) ghRun(view, cx, url, "Comment", () => commentOnPr(pr, body), () => view.ghComment.set_value(""));
      }, { primary: true, disabled: busy })));

  return h_flex().id("conv").size_full().min_h(0).p(18).gap(16).items_start().overflow_y_scrollbar()
    .child(v_flex().flex_1().min_w(0).gap(12).children(events.map(card))
      .when(threads.length > 0, (el) => el
        .child(div().pt(6).text_size(12).font_medium().text_color(t.dim)
          .child(`Review comments ${threads.length}${openThreads(threads) ? ` · ${openThreads(threads)} open` : ""}`))
        .children(threads.map(threadCard)))
      .when(drafts.length > 0, (el) => el
        .child(div().pt(6).text_size(12).font_medium().text_color(t.dim).child(`Your pending review · ${drafts.length} comment${drafts.length === 1 ? "" : "s"} (Review → submit to post)`))
        .children(drafts.map(draftCard)))
      .when(pr.state === "OPEN", (el) => el.child(prComposer)))
    .child(side);
}

const openThreads = (threads) => threads.filter((th) => !th.isResolved).length;
const THREAD_COLS = 100; // a thread in the diff wraps to this many monospace characters (7 px each)
const THREAD_LINE = 18;

function filesTab(view, t, cx, pr, url) {
  const entry = load(view, cx, `diff:${url}`, () => fetchDiff(url));
  const files = entry.data ?? [];
  const stats = new Map((pr.files ?? []).map((f) => [f.path, f]));
  const open = files.find((f) => f.path === view.prFile) ?? files[0];
  // The diff's items: its rows, each followed by the review threads on its line (threads off the
  // diff go first). Rebuilt when the file, its threads or an opened resolved thread change.
  view.openThread ??= new Set();
  const fileThreads = [...(pr.threads ?? []), ...(pr.pending?.drafts ?? [])].filter((th) => th.path === open?.path);
  const threadSig = fileThreads.map((th) => `${th.gid}.${th.comments.length}.${th.isResolved ? 1 : 0}`).join(",");
  const itemsKey = open && `${pr.url}:${open.path}:${threadSig}:${[...view.openThread].join(",")}`;
  if (open && view.rowsFor !== itemsKey) {
    view.rowsFor = itemsKey;
    const rows = diffRows(open.lines);
    const at = placeThreads(rows, fileThreads);
    const thread = (th) => ({ thread: th, lines: threadLines(th, view.openThread.has(th.id), THREAD_COLS) });
    view.diffRows = [...(at.get(-1) ?? []).map(thread), ...rows.flatMap((r, i) => [r, ...(at.get(i) ?? []).map(thread)])];
    view.diffSizes = view.diffRows.map((it) => (it.thread ? it.lines.length * THREAD_LINE + 22 : 20));
    view.diffWidth = Math.max(600, THREAD_COLS * 7 + 150, ...open.lines.map((l) => l.length * 7 + 90));
  }
  // Viewed marks: my click shows at once (view.viewed) and GitHub's state takes over on the refetch.
  view.viewed ??= new Map();
  const isViewed = (path) => view.viewed.get(`${url}:${path}`) ?? stats.get(path)?.viewerViewedState === "VIEWED";
  const viewedCount = files.filter((f) => isViewed(f.path)).length;
  const toggleViewed = (path, cx) => {
    const next = !isViewed(path);
    view.viewed.set(`${url}:${path}`, next);
    // Marking a file viewed moves on to the next file not viewed yet, as a review goes.
    if (next && open?.path === path) view.prFile = (files.find((f, i) => i > files.indexOf(open) && !isViewed(f.path)) ?? files.find((f) => !isViewed(f.path)) ?? open).path;
    cx.notify();
    cx.spawn(async () => {
      try { await setViewed(pr, path, next); } catch (e) {
        view.viewed.delete(`${url}:${path}`);
        notify({ title: "Viewed mark not saved", body: String(e.message ?? e).slice(0, 300), level: "error" });
        cx.notify();
      }
    });
  };
  const threadsByFile = new Map();
  for (const th of pr.threads ?? []) if (!th.isResolved) threadsByFile.set(th.path, (threadsByFile.get(th.path) ?? 0) + 1);
  const list = v_flex().id("pr-files").w(320).flex_none().h_full().min_h(0).p(6).gap(1).overflow_y_scrollbar().border_r(1).border_color(t.border)
    .child(div().px(8).py(6).text_size(11).font_medium().text_color(t.dim)
      .child(`FILES  ${files.length || pr.files.length}${files.length ? `  ·  ${viewedCount} viewed` : ""}`))
    .when(!files.length, (el) => el.child(div().px(8).text_size(12).text_color(entry.error ? ink(t, "blocked", t.popover) : t.dim).child(entry.error ?? "Loading the diff…")))
    .children(files.map((f) => {
      const s = stats.get(f.path), parts = f.path.split("/"), name = parts.pop();
      const kind = s?.changeType === "ADDED" ? ["A", "done"] : s?.changeType === "DELETED" ? ["D", "blocked"] : ["M", "working"];
      return h_flex().id(`pf-${f.path}`).h(40).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .when(open?.path === f.path, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { view.prFile = f.path; cx.notify(); })
        .child(div().id(`pv-${f.path}`).size(14).flex_none().rounded(3).border_1().flex().items_center().justify_center()
          .border_color(isViewed(f.path) ? t.accent : t.border).when(isViewed(f.path), (el) => el.bg(t.accent))
          .text_size(10).text_color(onFill(t, t.accent)).child(isViewed(f.path) ? "✓" : "")
          .tooltip(isViewed(f.path) ? "Viewed. Click to unmark" : "Mark as viewed")
          .on_click((_e, cx) => { cx.stop_propagation(); toggleViewed(f.path, cx); }))
        .child(div().w(12).text_size(11).text_color(ink(t, kind[1], t.popover)).child(kind[0]))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(name))
          .when(parts.length > 0, (el) => el.child(div().truncate().text_size(10.5).text_color(t.dim).child(parts.join("/")))))
        .when(threadsByFile.has(f.path), (el) => el.child(div().px(5).rounded(8).bg(t.raised).text_size(11)
          .text_color(ink(t, "working", t.raised)).tooltip("Open review comments").child(String(threadsByFile.get(f.path)))))
        .when(Boolean(s), (el) => el.child(div().text_size(11).text_color(ink(t, "done", t.popover)).child(`+${s.additions}`))
          .child(div().text_size(11).text_color(ink(t, "blocked", t.popover)).child(`−${s.deletions}`)));
    }));

  const add = t.ansi2 ?? t.done, del = t.ansi1 ?? t.blocked;
  // A review thread under its line; its height is threadLines' count, so the list's sizes hold.
  // A resolved thread is one line until clicked.
  const LINE = {
    head: (el, th) => el.font_semibold().text_color(th.isResolved ? t.dim : ink(t, "working", t.surface)),
    who: (el) => el.font_medium().text_color(t.muted), text: (el) => el.text_color(t.foreground),
    code: (el) => el.text_color(t.dim), gap: (el) => el,
    del: (el) => el.bg(`${del.slice(0, 7)}33`).text_color(t.foreground), add: (el) => el.bg(`${add.slice(0, 7)}33`).text_color(t.foreground),
  };
  const threadItem = ({ thread: th, lines }) => div().h(lines.length * THREAD_LINE + 22).flex_none().pl(100).py(4)
    .child(v_flex().id(`thd-${th.id}`).w(THREAD_COLS * 7 + 24).h(lines.length * THREAD_LINE + 14).px(12).py(7).rounded(6)
      .bg(t.surface).border_1().border_color(th.isResolved ? t.border : ink(t, "working", t.surface))
      .when(th.isResolved, (el) => el.cursor_pointer())
      .children(lines.map((l) => LINE[l.kind](div().h(THREAD_LINE).flex_none().whitespace_nowrap().overflow_hidden()
        .child(l.kind === "del" ? `- ${l.text}` : l.kind === "add" ? `+ ${l.text}` : l.text || " "), th))));
  const row = (item) => (item.thread ? threadItem(item) : diffRow(item));
  const target = view.lineTarget?.kind === "line" && view.lineTarget.path === open?.path ? view.lineTarget : null;
  const picked = (kind, old, number) => target && (target.side === "LEFT"
    ? kind !== "+" && old >= (target.startLine ?? target.line) && old <= target.line
    : kind !== "-" && number >= (target.startLine ?? target.line) && number <= target.line);
  const diffRow = ({ kind, old, number, text }) => kind === "@"
    ? div().w_full().px(12).h(20).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text)
    : h_flex().w_full().h(20).flex_none().gap(8)
      .when(kind === "+", (e) => e.bg(`${add.slice(0, 7)}22`)).when(kind === "-", (e) => e.bg(`${del.slice(0, 7)}22`))
      .when(Boolean(picked(kind, old, number)), (e) => e.bg(`${t.accent.slice(0, 7)}44`))
      .child(div().w(38).flex_none().text_right().text_color(t.dim).child(old === undefined ? "" : String(old)))
      .child(div().w(38).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().w(12).flex_none().text_color(kind === "+" ? ink(t, "done", t.background) : kind === "-" ? ink(t, "blocked", t.background) : t.dim).child(kind === " " ? "" : kind))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(text));

  // The list keeps its scroll offset under its id; one id per file stops a long file's offset
  // leaving a shorter file blank until scrolled.
  const listId = `pr-diff:${pr.url}:${open?.path ?? ""}`;
  // Handlers throw inside the row renderer, so every row click goes through the list's click:
  // a line starts a comment (Shift+click extends it to a range), a thread opens its reply box, a
  // closed resolved thread opens first.
  const diffKey = (i) => (view.diffRows[i]?.thread ? `t:${view.diffRows[i].thread.id}` : String(i));
  const pickItem = (key, cx) => {
    if (key.startsWith("t:")) {
      const th = fileThreads.find((x) => x.id === key.slice(2));
      if (!th) return;
      const selected = view.lineTarget?.thread?.gid === th.gid;
      if (th.isResolved && (!view.openThread.has(th.id) || selected)) {
        if (selected) { view.openThread.delete(th.id); view.lineTarget = null; } else view.openThread.add(th.id);
      }
      if (!selected) view.lineTarget = { kind: th.pending ? "draft" : "reply", thread: th, url };
      cx.notify();
      return;
    }
    const r = view.diffRows[Number(key)];
    if (!r || r.thread || !["+", "-", " "].includes(r.kind)) return;
    const side = r.kind === "-" ? "LEFT" : "RIGHT";
    const line = side === "LEFT" ? r.old : r.number;
    const prev = view.lineTarget;
    const anchor = view.shiftDown && prev?.kind === "line" && prev.path === open.path && prev.side === side ? prev.anchor : line;
    view.lineTarget = { kind: "line", url, path: open.path, side, anchor, startLine: Math.min(anchor, line), line: Math.max(anchor, line) };
    cx.notify();
  };
  const boxOpen = view.lineTarget && (view.lineTarget.path ?? view.lineTarget.thread?.path) === open?.path;
  const diff = v_flex().flex_1().min_w(0).h_full().min_h(0).bg(t.background)
    .when(Boolean(open), (el) => el.child(h_flex().px(12).h(34).flex_none().items_center().gap(8).border_b(1).border_color(t.border).text_size(12)
      .child(div().flex_1().truncate().text_color(t.foreground).child(open.path))
      .child(div().text_color(t.dim).child("Click a line to comment, Shift+click for a range"))
      .when(Boolean(open.capped), (el) => el.child(div().text_color(t.dim).child("first 3,000 lines")))
      .child(button(t, "pf-viewed", isViewed(open.path) ? "Viewed ✓" : "Mark viewed", (cx) => toggleViewed(open.path, cx)))))
    .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.foreground)
      .on_mouse_down("left", (e) => { view.shiftDown = Boolean(e.modifiers?.shift); })
      .child(div().id("pr-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(view.diffWidth ?? 600).h_full()
          .child(v_virtual_list(listId, (view.diffRows ?? []).length, view.diffSizes ?? 20, diffKey,
            (range) => (view.diffRows ?? []).slice(range.start, range.end).map(row)).size_full()
            .on_item_click(pickItem))))
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0()))
    .when(Boolean(boxOpen), (el) => el.child(composer(view, t, cx, pr, url, view.diffRows ?? [])));

  return h_flex().size_full().min_h(0).child(list).child(diff);
}
