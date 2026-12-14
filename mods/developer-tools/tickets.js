// The Tickets page: ticket drafts that agents post with `hx ticket add`. Alex reads each draft and
// approves or rejects it with an optional note; `hx ticket` records the answer and sends it to the
// agent, which files an approved draft and records the key.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { exec, home, appHome, theme, watchFolder, readTextFile, checking } from "herdr";
import { fold, isFollowUp, isPending, ordered, triggerText, undelivered, ticketMeta } from "./ticket-store.js";

const STORE = () => `${home()}/.claude/tickets/drafts.jsonl`;

const SAMPLE = [
  { ev: "add", id: "T-1", title: "Saved filter resets after reload", body: "## Why this matters\nThe filter resets.\n\n## Done when\n- It stays after a reload.", tracker: "linear", type: "Bug", points: 2, repo: "RP_25", asker: { name: "Pikachu" }, at: "2026-12-10T10:00:00Z" },
  { ev: "add", id: "T-2", title: "Sample filed draft", body: "Body", tracker: "jira", asker: { name: "Eevee" }, at: "2026-12-10T10:05:00Z" },
  { ev: "approve", id: "T-2", note: "", at: "2026-12-10T10:06:00Z" },
  { ev: "filed", id: "T-2", key: "RIPPLE-1", at: "2026-12-10T10:07:00Z" },
  { ev: "add", id: "T-3", title: "Sample follow-up: check the nightly run", body: "Body", tracker: "none", trigger: "after the deploy", when_merged: ["RP_25#1"], when_date: "2026-12-20", asker: { name: "Eevee" }, at: "2026-12-10T10:08:00Z" },
].map((e) => JSON.stringify(e)).join("\n");

// Ticket draft state lives on the Developer tools view; this attaches it and starts watching the store.
export function initTickets(view, cx) {
  view.tickets = [];
  view.ticketOpen = null;
  view.ticketBusy = null;
  view.ticketError = "";
  view.ticketNote = InputState.new({ placeholder: "Note for the agent (needed to reject; to change the text, Reject)" });
  if (checking()) { view.tickets = fold(SAMPLE); view.ticketOpen = "T-1"; return; }
  const dir = STORE().replace(/\/[^/]*$/, "");
  cx.spawn(async (cx) => {
    await exec("node", ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", dir]).catch(() => null);
    for (;;) {
      try { view.tickets = fold(await readTextFile(STORE()) ?? ""); } catch (e) { view.ticketError = String(e); }
      cx.notify();
      if ((await watchFolder(dir).catch(() => null)) === null) return;
    }
  });
}

// A follow-up waits on its trigger, so it does not count as waiting on Alex; status-report says when it is due.
const awaitsAlex = (r) => isPending(r) && !isFollowUp(r);

export const pendingTickets = (view) => (view.tickets ?? []).filter(awaitsAlex).length;

// Drafts first, then follow-ups, then answered ones.
const listOrder = (records) => { const all = ordered(records); return [...all.filter(awaitsAlex), ...all.filter((r) => !awaitsAlex(r))]; };

function answer(view, r, verb, cx) {
  const note = view.ticketNote.value().trim();
  if (verb === "reject" && !note) { view.ticketError = "Write what the agent should change, then Reject."; cx.notify(); return; }
  if (view.ticketBusy) return;
  view.ticketBusy = r.id; view.ticketError = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const args = verb === "deliver" || verb === "undo" ? [r.id] : [r.id, ...(note ? [note] : [])];
    const out = await exec("node", [`${appHome()}/hx/hx.mjs`, "ticket", verb, ...args, "--panel"], { timeout: 150000 }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (out.code !== 0) view.ticketError = (out.stderr || out.stdout || "failed").trim().replace(/^hx: /, "");
    else if (verb !== "deliver" && verb !== "undo") {
      view.ticketNote.set_value("");
      // Move on to the next draft that waits, so a batch reviews in one pass.
      view.ticketOpen = listOrder(view.tickets).find((x) => awaitsAlex(x) && x.id !== r.id)?.id ?? r.id;
    }
    view.ticketBusy = null;
    cx.notify();
  });
}

function statusChip(t, r) {
  const [word, color] = r.status === "pending" ? (isFollowUp(r) ? ["Follow-up", t.muted] : ["Waiting", t.working]) : r.status === "approved" ? ["Approved", t.done]
    : r.status === "filed" ? [r.key, t.done] : r.status === "rejected" ? ["Rejected", t.blocked] : ["Withdrawn", t.dim];
  return div().flex_none().px(6).h(18).flex().items_center().rounded(4).border_1().border_color(color)
    .text_size(10.5).text_color(color).child(undelivered(r) ? `${word}, not delivered` : word);
}

function answered(r) {
  if (r.status === "withdrawn") return `Withdrawn${r.verdict_note ? `: ${r.verdict_note}` : ""}`;
  const verdict = `${r.status === "rejected" ? "Rejected" : "Approved"} by ${r.answered_by}${r.verdict_note ? `: ${r.verdict_note}` : ""}`;
  if (r.status === "filed") return `${verdict}. Filed as ${r.key}.`;
  return r.status === "approved" ? `${verdict}. Waiting for the agent to file it.` : verdict;
}

function detail(view, t, r, cx) {
  if (!r) return div().flex_1().h_full().flex().items_center().justify_center().text_size(12.5).text_color(t.dim).child("No ticket drafts yet. Agents post them with hx ticket add.");
  const meta = [ticketMeta(r), isFollowUp(r) && `due ${triggerText(r)}`, r.batch && `batch ${r.batch}`, r.asker?.name && `from ${r.asker.name}`, r.replaces && `replaces ${r.replaces}`, r.created_at?.slice(0, 16).replace("T", " ")].filter(Boolean).join("  ·  ");
  const busy = view.ticketBusy === r.id;
  const bar = isPending(r)
    ? h_flex().gap(6).items_center().p(10).border_t(1).border_color(t.border)
      .child(div().flex_1().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.popover)
        .child(Input.new(view.ticketNote).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(view.button(`approve-${r.id}`, busy ? "Sending…" : "Approve", (cx) => answer(view, r, "approve", cx), { primary: true, label: `Approve ${r.id}` }))
      .child(view.button(`reject-${r.id}`, "Reject", (cx) => answer(view, r, "reject", cx), { label: `Reject ${r.id}` }))
      .when(undelivered(r), (el) => el.child(view.button(`deliver-${r.id}`, "Send undo again", (cx) => answer(view, r, "deliver", cx), { tooltip: r.delivery?.error ?? "" })))
    : h_flex().gap(8).items_center().p(10).border_t(1).border_color(t.border)
      .child(div().flex_1().text_size(12).text_color(t.muted).child(answered(r)))
      .when(Boolean(r.url), (el) => el.child(view.button(`link-${r.id}`, `Open ${r.key}`, (cx) => cx.open_url(r.url))))
      .when(r.status === "approved" || r.status === "rejected", (el) => el.child(view.button(`undo-${r.id}`, busy ? "Sending…" : `Undo ${r.status === "approved" ? "approval" : "rejection"}`, (cx) => answer(view, r, "undo", cx), { label: `Undo the answer on ${r.id}`, tooltip: "It waits for your answer again; the agent is told not to act on this one" })))
      .when(undelivered(r), (el) => el.child(view.button(`deliver-${r.id}`, "Send again", (cx) => answer(view, r, "deliver", cx), { tooltip: r.delivery?.error ?? "" })));
  return v_flex().flex_1().min_w(0).h_full()
    .child(v_flex().id("ticket-detail").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(14).text_color(t.foreground).child(`${r.id}  ${r.title}`))
        .child(statusChip(t, r)))
      .child(div().text_size(11.5).text_color(t.dim).child(meta))
      .child(div().text_size(13).text_color(t.foreground).child(TextView.markdown(`ticket-body-${r.id}`, r.body).selectable(true))))
    .when(Boolean(view.ticketError), (el) => el.child(div().px(10).py(6).text_size(11.5).text_color(t.blocked).child(view.ticketError)))
    .child(bar);
}

export function ticketsSection(view, cx) {
  const t = theme();
  const list = listOrder(view.tickets);
  const open = list.find((r) => r.id === view.ticketOpen) ?? list.find(awaitsAlex) ?? list[0];
  return h_flex().flex_1().min_h(0).items_start()
    .child(v_flex().id("ticket-list").w(280).flex_none().h_full().overflow_y_scrollbar().border_r(1).border_color(t.border).p(6).gap(2)
      .children(list.map((r) => {
        const on = r === open;
        return v_flex().id(`ticket-${r.id}`).px(8).py(6).gap(3).rounded(6).cursor_pointer()
          .bg(on ? t.selected : t.surface).hover((x) => x.bg(t.hover))
          .role("button").accessibility_label(`${r.id} ${r.title} ${r.status}`)
          .on_click((_e, cx) => { view.ticketOpen = r.id; view.ticketError = ""; cx.notify(); })
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.title))
            .child(statusChip(t, r)))
          .child(div().truncate().text_size(11.5).text_color(t.muted).child(`${r.id}  ·  ${ticketMeta(r)}`));
      })))
    .child(detail(view, t, open, cx));
}
