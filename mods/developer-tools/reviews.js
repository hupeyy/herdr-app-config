// The Reviews page: drafted PR reviews that agents post with `hx review add`. Alex reads each draft
// and approves or rejects it with an optional note; `hx review` records the answer and sends it to
// the agent, which posts an approved review on GitHub and records that it did.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { exec, home, appHome, theme, watchFolder, readTextFile, checking, shared, setShared, run } from "herdr";
import { fold, isPending, ordered, undelivered, prsLabel, outcomeName, isBareApprove, OUTCOMES, POST_LABEL, POSTED_LABEL } from "./pr-store.js";

const STORE = () => `${home()}/.claude/reviews/reviews.jsonl`;
const HX = () => `${appHome()}/hx/hx.mjs`;
const TASKS_LEASE_MS = 40000;

// Opens each PR as a tab in the Tasks panel after closing its unpinned tabs; opens the panel when it is shut.
function openInTasks(prs) {
  const open = Date.now() - (shared("tasks.board")?.at ?? 0) < TASKS_LEASE_MS;
  setShared("tasks.request", { target: { clear: true, targets: prs.map((p) => ({ kind: "pr", url: p.url })) }, at: Date.now() });
  if (!open) run("mod.open", { name: "tasks" });
}

const pr = (repo, number) => ({ repo, number, url: `https://github.com/ripplepoint/${repo}/pull/${number}` });
const SAMPLE = [
  { ev: "add", id: "R-1", prs: [pr("RP_25", 1459), pr("RP_25_Backend", 812)], risk: "med", result: "1 business, 1 technical", outcome: "comment", body: "", comments: [{ pr: "RP_25#1459", path: "src/app/filters/saved-filter.ts", line: 40, body: "The saved filter resets after a reload.", tag: "business" }], asker: { name: "Pikachu" }, at: "2026-12-10T10:00:00Z" },
  { ev: "add", id: "R-2", prs: [pr("db-refresh", 22)], risk: "low", result: "clean", outcome: "approve", body: "", comments: [], asker: { name: "Eevee" }, at: "2026-12-10T10:05:00Z" },
  { ev: "add", id: "R-3", prs: [pr("RP_25", 1401)], risk: "low", result: "clean", outcome: "approve", body: "", comments: [], asker: { name: "Eevee" }, at: "2026-12-10T10:06:00Z" },
  { ev: "approve", id: "R-3", note: "", at: "2026-12-10T10:07:00Z" },
  { ev: "posted", id: "R-3", at: "2026-12-10T10:08:00Z" },
].map((e) => JSON.stringify(e)).join("\n");

// Review state lives on the Developer tools view; this attaches it and starts watching the store.
export function initReviews(view, cx) {
  view.reviews = [];
  view.reviewOpen = null;
  view.reviewBusy = null;
  view.reviewError = "";
  view.reviewChoice = {};  // id -> the outcome Alex picked, when it differs from the draft
  view.reviewNote = InputState.new({ placeholder: "Note for the agent (needed to send back; to change the text, send it back)" });
  if (checking()) { view.reviews = fold(SAMPLE); view.reviewOpen = "R-1"; return; }
  const dir = STORE().replace(/\/[^/]*$/, "");
  cx.spawn(async (cx) => {
    await exec("node", ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", dir]).catch(() => null);
    for (;;) {
      try { view.reviews = fold(await readTextFile(STORE()) ?? ""); } catch (e) { view.reviewError = String(e); }
      cx.notify();
      if ((await watchFolder(dir).catch(() => null)) === null) return;
    }
  });
}

export const pendingReviews = (view) => (view.reviews ?? []).filter(isPending).length;

const hxReview = (verb, args) => exec("node", [HX(), "review", verb, ...args], { timeout: 150000 }).catch((e) => ({ code: 1, stderr: String(e) }));
const failure = (out) => (out.stderr || out.stdout || "failed").trim().replace(/^hx: /, "");

function answer(view, r, verb, cx) {
  const note = view.reviewNote.value().trim();
  if (verb === "reject" && !note) { view.reviewError = "Write what the agent should change, then Send back to agent."; cx.notify(); return; }
  if (view.reviewBusy) return;
  view.reviewBusy = r.id; view.reviewError = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const choice = view.reviewChoice[r.id];
    const outcome = verb === "approve" && choice && choice !== r.outcome ? ["--outcome", choice] : [];
    const out = await hxReview(verb, verb === "deliver" ? [r.id] : [r.id, ...(note ? [note] : []), ...outcome]);
    if (out.code !== 0) view.reviewError = failure(out);
    else if (verb !== "deliver") {
      view.reviewNote.set_value("");
      // Move on to the next review that waits, so a sweep is checked in one pass.
      view.reviewOpen = ordered(view.reviews).find((x) => isPending(x) && x.id !== r.id)?.id ?? r.id;
    }
    view.reviewBusy = null;
    cx.notify();
  });
}

function approveAllBare(view, items, cx) {
  if (view.reviewBusy || !items.length) return;
  view.reviewBusy = "all"; view.reviewError = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const failed = [];
    for (const r of items) {
      const out = await hxReview("approve", [r.id]);
      if (out.code !== 0) failed.push(`${r.id}: ${failure(out)}`);
    }
    view.reviewError = failed.join("\n");
    view.reviewBusy = null;
    cx.notify();
  });
}

function statusChip(t, r) {
  const [word, color] = r.status === "pending" ? ["Waiting", t.working] : r.status === "approved" ? ["Agent posting", t.working]
    : r.status === "posted" ? [POSTED_LABEL[r.outcome], r.outcome === "request-changes" ? t.blocked : t.done]
    : r.status === "rejected" ? ["Sent back", t.blocked] : ["Withdrawn", t.dim];
  return div().flex_none().px(6).h(18).flex().items_center().rounded(4).border_1().border_color(color)
    .text_size(10.5).text_color(color).child(undelivered(r) ? `${word}, not delivered` : word);
}

function answered(r) {
  if (r.status === "withdrawn") return `Withdrawn${r.verdict_note ? `: ${r.verdict_note}` : ""}`;
  const note = r.verdict_note ? `: ${r.verdict_note}` : "";
  if (r.status === "rejected") return `Sent back to the agent by ${r.answered_by}${note}`;
  const verdict = `${r.answered_by} chose ${POST_LABEL[r.outcome]}${note}`;
  if (r.status === "posted") return `${verdict}. On GitHub: ${POSTED_LABEL[r.outcome]}.`;
  return `${verdict}. Waiting for the agent to post it.`;
}

function comment(t, r, c, i) {
  const where = `${r.prs.length > 1 ? `${c.pr}  ` : ""}${c.path}${c.line ? `:${c.line}` : ""}`;
  return v_flex().gap(6).p(10).rounded(6).border_1().border_color(t.border).bg(t.popover)
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(where))
      .when(Boolean(c.tag), (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).border_1()
        .border_color(c.tag === "business" ? t.working : t.border).text_size(10.5)
        .text_color(c.tag === "business" ? t.working : t.muted).child(c.tag))))
    .child(div().text_size(12.5).text_color(t.foreground).child(TextView.markdown(`review-${r.id}-c${i}`, c.body).selectable(true)));
}

const PICK = { approve: "Approve", comment: "Comment", "request-changes": "Request changes", "fix-approve": "Fix, then approve" };

// What GitHub gets: the draft's outcome, switchable before posting.
function outcomePicker(view, t, r, choice) {
  return h_flex().gap(4).items_center().px(10).pt(8).role("radio_group").accessibility_label("What GitHub gets")
    .child(div().text_size(11.5).text_color(t.dim).mr(4).child("GitHub gets"))
    .children(Object.keys(OUTCOMES).map((o) => {
      const on = o === choice;
      return div().id(`pick-${r.id}-${o}`).h(22).px(8).flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
        .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : t.popover).text_color(on ? t.foreground : t.muted)
        .hover((x) => x.bg(t.hover)).role("radio_button").accessibility_label(`${PICK[o]}${on ? ", selected" : ""}${o === r.outcome ? ", drafted" : ""}`)
        .when(o === r.outcome && !on, (el) => el.tooltip("The agent drafted this outcome"))
        .on_click((_e, cx) => { view.reviewChoice[r.id] = o; cx.notify(); })
        .child(PICK[o]);
    }));
}

function detail(view, t, r, cx) {
  if (!r) return div().flex_1().h_full().flex().items_center().justify_center().text_size(12.5).text_color(t.dim).child("No PR reviews yet. pr-review posts them with hx review add.");
  const meta = [r.risk && `risk:${r.risk}`, `drafted as ${outcomeName({ outcome: r.drafted })}`, r.batch && `batch ${r.batch}`, r.asker?.name && `from ${r.asker.name}`, r.replaces && `replaces ${r.replaces}`, r.created_at?.slice(0, 16).replace("T", " ")].filter(Boolean).join("  ·  ");
  const busy = view.reviewBusy === r.id;
  const nothing = !r.body && !r.comments.length;
  const choice = view.reviewChoice[r.id] ?? r.outcome;
  const bar = isPending(r)
    ? v_flex().border_t(1).border_color(t.border)
      .child(outcomePicker(view, t, r, choice))
      .child(h_flex().gap(6).items_center().p(10)
        .child(div().flex_1().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.popover)
          .child(Input.new(view.reviewNote).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
        .child(view.button(`approve-${r.id}`, busy ? "Sending…" : POST_LABEL[choice], (cx) => answer(view, r, "approve", cx), { primary: true, label: `${POST_LABEL[choice]} for ${r.id}` }))
        .child(view.button(`reject-${r.id}`, "Send back to agent", (cx) => answer(view, r, "reject", cx), { label: `Send ${r.id} back to the agent` })))
    : h_flex().gap(8).items_center().p(10).border_t(1).border_color(t.border)
      .child(div().flex_1().text_size(12).text_color(t.muted).child(answered(r)))
      .when(Boolean(r.posted_url), (el) => el.child(view.button(`posted-${r.id}`, "Open review", (cx) => cx.open_url(r.posted_url))))
      .when(undelivered(r), (el) => el.child(view.button(`deliver-${r.id}`, "Send again", (cx) => answer(view, r, "deliver", cx), { tooltip: r.delivery?.error ?? "" })));
  return v_flex().flex_1().min_w(0).h_full()
    .child(v_flex().id("review-detail").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(14).text_color(t.foreground).child(`${r.id}  ${prsLabel(r)}`))
        .children(r.prs.map((p) => view.button(`open-${r.id}-${p.repo}-${p.number}`, `Open #${p.number}`, (cx) => cx.open_url(p.url), { label: `Open ${p.repo} pull request ${p.number}` })))
        .child(statusChip(t, r)))
      .child(div().text_size(11.5).text_color(t.dim).child(meta))
      .child(div().text_size(12.5).text_color(t.foreground).child(r.result))
      .when(nothing, (el) => el.child(div().text_size(12).text_color(t.muted).child("Nothing to post but the approval.")))
      .when(Boolean(r.body), (el) => el.child(v_flex().gap(4)
        .child(div().text_size(11.5).text_color(t.dim).child("Review body"))
        .child(div().text_size(12.5).text_color(t.foreground).child(TextView.markdown(`review-body-${r.id}`, r.body).selectable(true)))))
      .children(r.comments.map((c, i) => comment(t, r, c, i))))
    .when(Boolean(view.reviewError), (el) => el.child(div().px(10).py(6).text_size(11.5).text_color(t.blocked).child(view.reviewError)))
    .child(bar);
}

// PR / Risk / Result / Outcome / Status, the same columns as pr-review's chat table.
const COLS = [["PR", 150], ["Risk", 44], ["Result", 0], ["Outcome", 116], ["Status", 116]];
const cell = (t, w, child, color) => (w ? div().w(w).flex_none() : div().flex_1()).min_w(0).truncate().text_size(12).text_color(color ?? t.foreground).child(child);

function row(view, t, r, on) {
  return h_flex().id(`review-${r.id}`).px(8).h(30).gap(8).items_center().rounded(6).cursor_pointer()
    .bg(on ? t.selected : t.surface).hover((x) => x.bg(t.hover))
    .role("button").accessibility_label(`${r.id} ${prsLabel(r)} ${r.status}`)
    .on_click((_e, cx) => { view.reviewOpen = r.id; view.reviewError = ""; cx.notify(); })
    .child(cell(t, COLS[0][1], prsLabel(r)))
    .child(cell(t, COLS[1][1], r.risk ?? "-", t.muted))
    .child(cell(t, COLS[2][1], r.result, t.muted))
    .child(cell(t, COLS[3][1], PICK[isPending(r) ? view.reviewChoice[r.id] ?? r.outcome : r.outcome], t.muted))
    .child(div().w(COLS[4][1]).flex_none().flex().child(statusChip(t, r)));
}

export function reviewsSection(view, cx) {
  const t = theme();
  const list = ordered(view.reviews);
  const open = list.find((r) => r.id === view.reviewOpen) ?? list.find(isPending) ?? list[0];
  const pending = list.filter(isPending);
  const bare = pending.filter((r) => isBareApprove(r) && (view.reviewChoice[r.id] ?? r.outcome) === "approve");
  const all = view.reviewBusy === "all";
  return v_flex().flex_1().min_h(0)
    .child(h_flex().h(40).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(12).text_color(t.muted).child(pending.length ? `${pending.length} waiting for you` : "Nothing waiting"))
      .when(pending.length > 0, (el) => el.child(view.button("open-all", "Open all pending", () => openInTasks(pending.flatMap((r) => r.prs)),
        { tooltip: "Closes the Tasks panel's unpinned tabs and opens each waiting PR there" })))
      .when(bare.length > 0, (el) => el.child(view.button("approve-bare", all ? "Sending…" : `Post all bare approvals (${bare.length})`, (cx) => approveAllBare(view, bare, cx),
        { tooltip: "Posts an approval, with no body and no comments, for each waiting review the agent drafted that way" }))))
    .child(h_flex().flex_1().min_h(0).items_start()
      .child(v_flex().w(620).flex_none().h_full().border_r(1).border_color(t.border)
        .child(h_flex().px(14).h(26).gap(8).items_center().border_b(1).border_color(t.border)
          .children(COLS.map(([name, w]) => cell(t, w, name, t.dim).text_size(11))))
        .child(v_flex().id("review-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(2)
          .children(list.map((r) => row(view, t, r, r === open)))))
      .child(detail(view, t, open, cx)));
}
