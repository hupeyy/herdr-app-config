// The Proofs page: QA proofs that ticket agents post with `hx proof add`. Alex looks at each one
// and approves or rejects it with an optional note; `hx proof` records the answer and sends it to
// the agent. The files are local copies under data/proofs; nothing here uploads them.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, home, appHome, theme, watchFolder, readTextFile, checking, openOverlay } from "herdr";
import { fold, isPending, ordered, undelivered } from "./proof-store.js";

const STORE = () => `${home()}/.claude/proofs/proofs.jsonl`;
const MAX_W = 720;

const SAMPLE = [
  { ev: "add", id: "P-1", ticket: "RPT-1", pr: "RP_25#1", note: "Sample proof: the saved filter shows after reload", files: [{ name: "after.png", path: "mods/developer-tools/missing.png", kind: "image", w: 640, h: 360 }], asker: { name: "Pikachu" }, at: "2026-12-10T10:00:00Z" },
  { ev: "add", id: "P-2", ticket: "RPT-2", note: "Sample rejected proof", files: [], asker: { name: "Eevee" }, at: "2026-12-10T10:05:00Z" },
  { ev: "reject", id: "P-2", note: "Crop to the table", at: "2026-12-10T10:06:00Z" },
].map((e) => JSON.stringify(e)).join("\n");

// Proof state lives on the Developer tools view; this attaches it and starts watching the store.
export function initProofs(view, cx) {
  view.proofs = [];
  view.proofOpen = null;
  view.proofBusy = null;
  view.proofError = "";
  view.proofNote = InputState.new({ placeholder: "Note for the agent (needed to reject)" });
  if (checking()) { view.proofs = fold(SAMPLE); view.proofOpen = "P-1"; return; }
  const dir = STORE().replace(/\/[^/]*$/, "");
  cx.spawn(async (cx) => {
    await exec("node", ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", dir]).catch(() => null);
    for (;;) {
      try { view.proofs = fold(await readTextFile(STORE()) ?? ""); } catch (e) { view.proofError = String(e); }
      cx.notify();
      if ((await watchFolder(dir).catch(() => null)) === null) return;
    }
  });
}

export const pendingProofs = (view) => (view.proofs ?? []).filter(isPending).length;

function answer(view, r, verb, cx) {
  const note = view.proofNote.value().trim();
  if (verb === "reject" && !note) { view.proofError = "Write what the agent should fix, then Reject."; cx.notify(); return; }
  if (view.proofBusy) return;
  view.proofBusy = r.id; view.proofError = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const args = verb === "deliver" || verb === "undo" ? [r.id] : [r.id, ...(note ? [note] : [])];
    const out = await exec("node", [`${appHome()}/hx/hx.mjs`, "proof", verb, ...args, "--panel"], { timeout: 150000 }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (out.code !== 0) view.proofError = (out.stderr || out.stdout || "failed").trim().replace(/^hx: /, "");
    else if (verb !== "deliver" && verb !== "undo") {
      view.proofNote.set_value("");
      // Move on to the next proof that waits, so a batch reviews in one pass.
      view.proofOpen = ordered(view.proofs).find((x) => isPending(x) && x.id !== r.id)?.id ?? r.id;
    }
    view.proofBusy = null;
    cx.notify();
  });
}

const viewMedia = (r, i) => openOverlay({ mod: "media", kind: "dialog", width: 0.94, height: 0.94, frame: "none", props: {
  index: i,
  items: r.files.map((f) => ({ kind: f.kind, path: f.path, name: f.name, w: f.w, h: f.h, poster: f.poster })),
} });

function statusChip(t, r) {
  const [word, color] = r.status === "pending" ? ["Waiting", t.working] : r.status === "approved" ? ["Approved", t.done]
    : r.status === "rejected" ? ["Rejected", t.blocked] : ["Withdrawn", t.dim];
  return div().flex_none().px(6).h(18).flex().items_center().rounded(4).border_1().border_color(color)
    .text_size(10.5).text_color(color).child(undelivered(r) ? `${word}, not delivered` : word);
}

function fileView(view, t, r, f, i) {
  const picture = f.kind === "video" ? f.poster : f.path;
  const w = Math.min(f.w ?? MAX_W, MAX_W);
  const h = f.w && f.h ? Math.round((w * f.h) / f.w) : Math.round(w * 0.5625);
  const label = `${f.name}${f.kind === "video" ? " (video)" : f.kind === "gif" ? " (GIF)" : ""}`;
  return v_flex().gap(4).flex_none()
    .child(h_flex().gap(8).items_center()
      .child(div().text_size(11.5).text_color(t.muted).child(label))
      .child(view.button(`open-${r.id}-${i}`, f.kind === "video" ? "Play" : "Enlarge", () => viewMedia(r, i), { label: `${f.kind === "video" ? "Play" : "Enlarge"} ${f.name}` })))
    .child(picture
      ? div().id(`pic-${r.id}-${i}`).w(w).h(h).rounded(4).overflow_hidden().border_1().border_color(t.border).cursor_pointer()
        .tooltip(f.kind === "video" ? "Click to play" : "Click to enlarge")
        .on_click(() => viewMedia(r, i))
        .child(image(picture).w(w).h(h))
      : div().w(w).h(48).rounded(4).border_1().border_color(t.border).flex().items_center().justify_center()
        .text_size(11.5).text_color(t.dim).child("No preview: use Play"));
}

function detail(view, t, r, cx) {
  if (!r) return div().flex_1().h_full().flex().items_center().justify_center().text_size(12.5).text_color(t.dim).child("No proofs yet. Agents post them with hx proof add.");
  const meta = [r.pr, r.branch, r.asker?.name && `from ${r.asker.name}`, r.replaces && `replaces ${r.replaces}`, r.created_at?.slice(0, 16).replace("T", " ")].filter(Boolean).join("  ·  ");
  const busy = view.proofBusy === r.id;
  const bar = isPending(r)
    ? h_flex().gap(6).items_center().p(10).border_t(1).border_color(t.border)
      .child(div().flex_1().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.popover)
        .child(Input.new(view.proofNote).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(view.button(`approve-${r.id}`, busy ? "Sending…" : "Approve", (cx) => answer(view, r, "approve", cx), { primary: true, label: `Approve ${r.id}` }))
      .child(view.button(`reject-${r.id}`, "Reject", (cx) => answer(view, r, "reject", cx), { label: `Reject ${r.id}` }))
      .when(undelivered(r), (el) => el.child(view.button(`deliver-${r.id}`, "Send undo again", (cx) => answer(view, r, "deliver", cx), { tooltip: r.delivery?.error ?? "" })))
    : h_flex().gap(8).items_center().p(10).border_t(1).border_color(t.border)
      .child(div().flex_1().text_size(12).text_color(t.muted).child(`${r.status === "withdrawn" ? "Withdrawn" : `${r.status === "approved" ? "Approved" : "Rejected"} by ${r.answered_by}`}${r.verdict_note ? `: ${r.verdict_note}` : ""}`))
      .when(r.status === "approved" || r.status === "rejected", (el) => el.child(view.button(`undo-${r.id}`, busy ? "Sending…" : `Undo ${r.status === "approved" ? "approval" : "rejection"}`, (cx) => answer(view, r, "undo", cx), { label: `Undo the answer on ${r.id}`, tooltip: "It waits for your answer again; the agent is told not to act on this one" })))
      .when(undelivered(r), (el) => el.child(view.button(`deliver-${r.id}`, "Send again", (cx) => answer(view, r, "deliver", cx), { tooltip: r.delivery?.error ?? "" })));
  return v_flex().flex_1().min_w(0).h_full()
    .child(v_flex().id("proof-detail").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(14).text_color(t.foreground).child(`${r.ticket ?? "No ticket"}  ${r.id}`))
        .child(statusChip(t, r)))
      .child(div().text_size(11.5).text_color(t.dim).child(meta))
      .child(div().text_size(13).text_color(t.foreground).child(r.note))
      .children(r.files.map((f, i) => fileView(view, t, r, f, i))))
    .when(Boolean(view.proofError), (el) => el.child(div().px(10).py(6).text_size(11.5).text_color(t.blocked).child(view.proofError)))
    .child(bar);
}

export function proofsSection(view, cx) {
  const t = theme();
  const list = ordered(view.proofs);
  const open = list.find((r) => r.id === view.proofOpen) ?? list.find(isPending) ?? list[0];
  return h_flex().flex_1().min_h(0).items_start()
    .child(v_flex().id("proof-list").w(280).flex_none().h_full().overflow_y_scrollbar().border_r(1).border_color(t.border).p(6).gap(2)
      .children(list.map((r) => {
        const on = r === open;
        return v_flex().id(`proof-${r.id}`).px(8).py(6).gap(3).rounded(6).cursor_pointer()
          .bg(on ? t.selected : t.surface).hover((x) => x.bg(t.hover))
          .role("button").accessibility_label(`${r.id} ${r.ticket ?? ""} ${r.status}`)
          .on_click((_e, cx) => { view.proofOpen = r.id; view.proofError = ""; cx.notify(); })
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(`${r.ticket ?? "No ticket"}  ${r.id}`))
            .child(statusChip(t, r)))
          .child(div().truncate().text_size(11.5).text_color(t.muted).child(r.note));
      })))
    .child(detail(view, t, open, cx));
}
