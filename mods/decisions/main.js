// Decisions: every decision an agent needs from Alex, in one table (# | Decision | Context |
// Suggestion), grouped by ticket. Agents add rows with `hx decide add`; an answer here runs
// `hx decide answer`, which saves it and sends it to the agent that acts on it.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, home, appHome, theme, watchFolder, readTextFile, shared, setShared, checking, props, run, settings } from "herdr";
import { fold, groups, inRoot, isOpen, openByRoot, undelivered } from "./store.js";
import { jiraKey, fetchTicket, JIRA_TTL, LINEAR_KEY, linearUrl } from "./jira.js";

// The PRs and tickets a decision names (its ticket, its text): chips that open them in Tasks.
const GH_ORG = "ripplepoint"; // the owner of a PR written as "repo#70"
function linksIn(r) {
  const text = `${r.ticket ?? ""} ${r.decision} ${r.context}`;
  const prs = new Map(), keys = new Set();
  for (const m of text.matchAll(/https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g)) prs.set(`${m[2]}#${m[3]}`, m[0]);
  for (const m of text.replace(/https?:\/\/\S+/g, " ").matchAll(/(?<![\w/])([A-Za-z][\w.-]*)#(\d+)\b/g)) {
    if (!prs.has(`${m[1]}#${m[2]}`)) prs.set(`${m[1]}#${m[2]}`, `https://github.com/${GH_ORG}/${m[1]}/pull/${m[2]}`);
  }
  for (const m of text.replace(/https?:\/\/\S+/g, " ").matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)) keys.add(m[0]);
  return [
    ...[...keys].map((key) => ({ label: key, target: { kind: "ticket", key } })),
    ...[...prs].map(([label, url]) => ({ label, target: { kind: "pr", url } })),
  ];
}

const WIDE = 720; // below this the four columns stack as a card
const FILTERS = [["open", "Open"], ["answered", "Answered"], ["withdrawn", "Withdrawn"], ["all", "All"]];
const SAMPLE = [
  '{"ev":"add","id":"D-1","at":"2026-11-30T10:00:00Z","ticket":"RIPPLE-1","asker":{"name":"Pikachu - api","terminal":"t9"},"owner":"asker","decision":"Rebase or merge?","context":"The branch is 40 commits behind.","options":["Rebase","Merge"],"suggestion":{"answer":"Rebase","reason":"linear history"},"command":"git push --force-with-lease"}',
  '{"ev":"add","id":"D-2","at":"2026-11-30T10:01:00Z","ticket":"RIPPLE-1","asker":{"name":"Pikachu - api","terminal":"t9"},"owner":"asker","decision":"Ship it?","context":"CI is green.","options":[],"suggestion":{"answer":"Yes","reason":""}}',
  '{"ev":"answer","id":"D-2","at":"2026-11-30T10:02:00Z","answer":"Yes","by":"Alex"}',
  '{"ev":"delivery","id":"D-2","at":"2026-11-30T10:02:01Z","to":"t9","ok":false,"error":"blocked"}',
  '{"ev":"link","id":"D-1","to":"D-2","at":"2026-11-30T10:03:00Z"}',
].join("\n");

function age(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  return mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
}

export default class Decisions extends View {
  init(_props, cx) {
    // props.store: another store file (tests). The default is the one `hx decide` writes.
    this.store = props()?.store ?? `${home()}/.claude/decisions/decisions.jsonl`;
    this.all = []; // every workspace's; this.records is the one on screen
    this.filter = "open";
    this.typing = null; // id of the row whose free-text box is open
    this.busy = null;   // id of the row whose answer is being sent
    this.copied = null;
    this.error = "";
    this.text = InputState.new({ placeholder: "Your answer, then Enter" });
    this.jira = {}; // key -> { summary, status, category, url, at } or { failed, at }
    try { this.jira = JSON.parse(localStorage.getItem("jira") ?? "{}"); } catch {}
    this.text.on("submit", (_e, cx) => { if (this.typing) this.answer(this.typing, this.text.value(), cx); });
    if (checking()) {
      this.all = fold(SAMPLE); this.typing = "D-1";
      this.jira = { "RIPPLE-1": { summary: "Sample ticket", status: "In Progress", category: "indeterminate", url: "https://example.invalid/browse/RIPPLE-1", at: Date.now() } };
      return;
    }
    cx.timer.every(JIRA_TTL, (cx) => this.refreshJira(cx));
    cx.spawn(async (cx) => {
      const dir = this.store.replace(/[\\/][^\\/]*$/, "");
      // The folder must exist before it can be watched.
      await exec("node", ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", dir]).catch(() => null);
      for (;;) {
        await this.load();
        cx.notify();
        this.refreshJira(cx);
        // A rejected watch would spin; the ↻ button still reloads.
        if ((await watchFolder(dir).catch(() => null)) === null) return;
      }
    });
  }

  // The decisions of the workspace on screen: an agent's decision pertains only to its workspace.
  get records() { return inRoot(this.all, shared("root.active")); }

  async load() {
    try {
      this.all = fold(await readTextFile(this.store) ?? "");
      if (!props()?.store) setShared("decisions.openByRoot", openByRoot(this.all));
    } catch (e) { this.error = String(e); }
  }

  // Runs beside the table and never blocks it: a group shows its bare key until Jira answers,
  // and keeps the last good summary when a later read fails.
  refreshJira(cx) {
    const keys = [...new Set(this.records.map((r) => jiraKey(r.ticket)).filter((k) => k && !LINEAR_KEY.test(k)))]
      .filter((key) => Date.now() - (this.jira[key]?.at ?? 0) >= JIRA_TTL);
    if (!keys.length) return;
    for (const key of keys) this.jira[key] = { ...this.jira[key], at: Date.now() };
    cx.spawn(async (cx) => {
      await Promise.all(keys.map(async (key) => {
        try { this.jira[key] = { ...(await fetchTicket(key)), at: Date.now() }; }
        catch { this.jira[key] = { ...this.jira[key], failed: true }; }
      }));
      try { localStorage.setItem("jira", JSON.stringify(this.jira)); } catch {}
      cx.notify();
    });
  }

  openTicket(key, url, cx) {
    const linear = LINEAR_KEY.test(key);
    this.openInTasks({ kind: linear ? "linear" : "ticket", key: key.toUpperCase().replace(/^RIP-/, "RPT-"), url }, url, cx);
  }

  // A ticket, issue or PR as a tab in the Tasks board, as the Reader opens links; the system
  // browser when Tasks is missing or has Linear turned off.
  openInTasks(target, url, cx) {
    cx.spawn(async (cx) => {
      const tasks = await readTextFile(`${appHome()}/mods/tasks/mod.json`).then(() => true, () => false);
      if (tasks && !(target.kind === "linear" && shared("tasks.integrations")?.linear === false)) {
        const open = Date.now() - (shared("tasks.board")?.at ?? 0) < 40000; // the board's lease
        setShared("tasks.request", { target, at: Date.now() });
        if (!open) run("mod.open", { name: "tasks" });
        return;
      }
      if (url) cx.open_url(url);
    });
  }

  groupHead(t, g) {
    // A Linear key links straight to Linear: no summary or status, since only Jira is read here.
    const key = jiraKey(g.ticket), j = !key ? null : LINEAR_KEY.test(key) ? { url: linearUrl(key), summary: "" } : this.jira[key];
    const count = div().flex_none().text_size(10.5).text_color(t.dim).child(`${g.rows.length} decision${g.rows.length === 1 ? "" : "s"}`);
    const name = div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(g.ticket);
    if (!j?.url) return h_flex().px(4).gap(6).items_center().child(name).child(count);
    const color = j.category === "done" ? t.done : j.category === "indeterminate" ? t.working : t.muted;
    return h_flex().px(4).gap(6).items_center().min_w(0)
      .child(name.id(`jira-${key}`).text_color(t.accent).cursor_pointer().hover((s) => s.underline())
        .tooltip(`Open ${key} in Tasks`).on_click((_e, cx) => this.openTicket(key, j.url, cx)))
      .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(j.summary))
      .when(Boolean(j.status), (el) => el.child(this.tag(t, j.status, color)))
      .child(count);
  }

  hx(args) {
    const extra = props()?.store ? ["--store", this.store] : [];
    return exec("node", [`${appHome()}/hx/hx.mjs`, "decide", ...args, "--panel", ...extra], { timeout: 150000 });
  }

  // `hx decide answer` saves the answer first and then delivers it, so a failed delivery
  // shows on the row (with Retry) and is never a lost answer.
  act(id, args, cx) {
    if (this.busy) return;
    this.busy = id; this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.hx(args).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) this.error = (r.stderr || r.stdout || `${id}: failed`).trim().replace(/^hx: /, "");
      else if (this.typing === id) { this.typing = null; this.text.set_value(""); }
      await this.load();
      this.busy = null;
      cx.notify();
    });
  }

  // kind "--final": a button's answer is the decision. "--more": Alex asks first, the row stays
  // open. Typed text has no kind: hx decide reads "explain ...", "why ...?" as a question.
  answer(id, text, cx, kind) {
    const answer = String(text ?? "").trim();
    if (!answer) { this.error = `${id}: write an answer first.`; cx.notify(); return; }
    this.act(id, ["answer", id, answer, ...(kind ? [kind] : [])], cx);
  }

  shown() {
    return this.records.filter((r) => this.filter === "all" || r.status === this.filter || (this.filter === "open" && (isOpen(r) || undelivered(r))));
  }

  button(t, id, label, onClick, { primary = false, disabled = false } = {}) {
    return div().id(id).px(8).h(24).flex().flex_none().items_center().rounded(6).text_size(12).border(1)
      .max_w_full().overflow_hidden()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.surface)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => onClick(cx)))
      .child(div().truncate().child(label));
  }

  tag(t, text, color) {
    return div().px(6).py(1).rounded(4).flex_none().text_size(10.5).bg(t.raised).text_color(color ?? t.muted).child(text);
  }

  label(t, text) {
    return div().text_size(10.5).font_semibold().text_color(t.dim).child(text.toUpperCase());
  }

  // What the Suggestion column holds: the suggestion, then every way to answer.
  suggestion(t, r) {
    const s = r.suggestion, open = isOpen(r), busy = this.busy === r.id, off = Boolean(this.busy);
    const col = v_flex().gap(6).min_w(0)
      .child(div().text_size(12.5).text_color(t.foreground).child(s?.answer ?? "No suggestion"))
      .when(Boolean(s?.reason), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(s.reason)));
    for (const [i, q] of r.questions.entries()) {
      col.child(v_flex().gap(2)
        .child(this.label(t, `${q.by} asked · ${age(q.at)}`))
        .child(div().text_size(12.5).text_color(i === r.questions.length - 1 && open ? t.working : t.muted).child(q.text)));
    }
    if (open && r.questions.length) {
      const d = r.delivery;
      if (d?.ok) col.child(div().text_size(11).text_color(t.dim).child(`Sent to ${d.name ?? d.to}${d.fallback ? ` (${d.fallback})` : ""}. Waiting for more context.`));
      else col.child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(d ? `Question not delivered: ${d.error}` : "Question not delivered yet"))
        .child(this.button(t, `retry-${r.id}`, busy ? "Sending…" : "Retry", (cx) => this.act(r.id, ["deliver", r.id], cx), { disabled: off })));
    }
    if (open) {
      col.child(h_flex().gap(4).flex_wrap().min_w(0)
        .when(Boolean(s?.answer), (el) => el.child(this.button(t, `take-${r.id}`, busy ? "Sending…" : "Take suggestion", (cx) => this.answer(r.id, s.answer, cx, "--final"), { primary: true, disabled: off })))
        .children(r.options.map((o, i) => this.button(t, `opt-${r.id}-${i}`, o, (cx) => this.answer(r.id, o, cx, "--final"), { disabled: off })))
        .child(this.button(t, `more-${r.id}`, "Need more context", (cx) => this.answer(r.id, "I need more context to decide this.", cx, "--more"), { disabled: off }))
        .child(this.button(t, `other-${r.id}`, this.typing === r.id ? "Cancel" : "Other…", (cx) => {
          this.typing = this.typing === r.id ? null : r.id;
          this.text.set_value("");
          if (this.typing) this.text.focus();
          cx.notify();
        }, { disabled: off })));
      if (this.typing === r.id) {
        col.child(h_flex().gap(4).items_center()
          .child(div().flex_1().min_w(0).h(26).px(6).flex().items_center().rounded(6).border(1).border_color(t.input).bg(t.background)
            .child(Input.new(this.text).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
          .child(this.button(t, `send-${r.id}`, "Answer", (cx) => this.answer(r.id, this.text.value(), cx), { primary: true, disabled: off })));
      }
    } else if (r.status === "answered") {
      col.child(v_flex().gap(2)
        .child(this.label(t, `${r.answered_by ?? "Alex"} answered${r.relayed_by ? ` (relayed by ${r.relayed_by})` : ""} · ${age(r.answered_at)}`))
        .child(div().text_size(12.5).text_color(t.done).child(r.answer)));
      const d = r.delivery;
      if (d?.ok) col.child(div().text_size(11).text_color(t.dim).child(`Sent to ${d.name ?? d.to}${d.fallback ? ` (${d.fallback})` : ""}`));
      else col.child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(d ? `Not delivered: ${d.error}` : "Not delivered yet"))
        .child(this.button(t, `retry-${r.id}`, busy ? "Sending…" : "Retry", (cx) => this.act(r.id, ["deliver", r.id], cx), { disabled: off })));
    } else {
      col.child(v_flex().gap(2)
        .child(this.label(t, `Withdrawn · ${age(r.answered_at)}`))
        .child(div().text_size(12.5).text_color(t.muted).child(r.withdrawn_reason || "No reason given")));
    }
    if (r.command) {
      col.child(h_flex().gap(4).items_center()
        .child(div().flex_1().min_w(0).px(6).py(3).rounded(4).bg(t.background).border(1).border_color(t.border)
          .font_family(settings().font_family).text_size(11.5).text_color(t.foreground).child(r.command))
        .child(this.button(t, `copy-${r.id}`, this.copied === r.id ? "Copied" : "Copy", (cx) => {
          cx.write_to_clipboard(r.command);
          this.copied = r.id;
          cx.notify();
        })));
    }
    return col;
  }

  meta(t, r) {
    // A column, so the text takes the Decision column's width and wraps inside it.
    return v_flex().gap(4).min_w(0)
      .child(div().w_full().min_w(0).text_size(10.5).text_color(t.dim).child(`${r.asker?.name ?? "unknown"} · ${age(r.created_at)}${r.owner === "manager" ? " · answer goes to the manager" : ""}`))
      .when(r.links.length > 0, (el) => el.child(h_flex().gap(4).flex_wrap().children(r.links.map((id) => this.tag(t, `↔ ${id}`)))));
  }

  row(t, r, wide) {
    const number = div().flex_none().w(40).text_size(12).font_semibold().text_color(isOpen(r) ? t.accent : t.dim).child(r.id);
    const decision = v_flex().gap(4).min_w(0)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(r.decision))
      .child(this.meta(t, r));
    const links = linksIn(r);
    const context = v_flex().gap(6).min_w(0)
      .child(div().text_size(12.5).text_color(t.foreground).child(r.context))
      .when(links.length > 0, (el) => el.child(h_flex().gap(5).flex_wrap().children(links.map((l) => div().id(`link-${r.id}-${l.label}`)
        .px(7).h(20).flex().items_center().rounded(5).bg(t.selected).text_size(11.5).text_color(t.accent).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`Open ${l.label} in Tasks`)
        .on_click((_e, cx) => (l.target.kind === "pr" ? this.openInTasks(l.target, l.target.url, cx) : this.openTicket(l.target.key, this.jira[l.target.key]?.url ?? (LINEAR_KEY.test(l.target.key) ? linearUrl(l.target.key) : ""), cx)))
        .child(l.label)))));
    const base = div().id(`row-${r.id}`).w_full().p(8).rounded(8).bg(t.surface).border(1)
      .border_color(undelivered(r) ? t.blocked : t.border);
    if (wide) {
      return base.flex().flex_row().gap(10).items_start()
        .child(number)
        .child(div().flex_basis(0).flex_grow(3).min_w(0).child(decision))
        .child(div().flex_basis(0).flex_grow(5).min_w(0).child(context))
        .child(div().flex_basis(0).flex_grow(4).min_w(0).child(this.suggestion(t, r)));
    }
    return base.flex().flex_col().gap(8)
      .child(h_flex().gap(6).items_start().child(number).child(div().flex_1().min_w(0).child(decision)))
      .child(v_flex().gap(2).child(this.label(t, "Context")).child(context))
      .child(v_flex().gap(2).child(this.label(t, "Suggestion")).child(this.suggestion(t, r)));
  }

  columns(t) {
    const head = (text, grow) => div().flex_basis(0).flex_grow(grow).min_w(0).child(this.label(t, text));
    return h_flex().px(16).pb(4).gap(10)
      .child(div().flex_none().w(40).child(this.label(t, "#")))
      .child(head("Decision", 3)).child(head("Context", 5)).child(head("Suggestion", 4));
  }

  render() {
    const t = theme();
    const wide = (this.width ?? 0) >= WIDE;
    const open = this.records.filter(isOpen).length;
    const count = (key) => this.records.filter((r) => key === "all" || r.status === key || (key === "open" && isOpen(r))).length;
    const shown = groups(this.shown());
    const ws = (shared("roots") ?? []).find((r) => r.id === shared("root.active"))?.name;
    return v_flex().id("decisions-root").size_full().min_h(0).bg(t.chrome)
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .child(h_flex().px(12).pt(10).pb(8).gap(6).items_center()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Decisions"))
        .when(Boolean(ws), (el) => el.child(div().text_size(12).text_color(t.dim).truncate().child(ws)))
        .child(this.tag(t, `${open} open`, open ? t.accent : t.muted))
        .child(div().flex_1())
        .when(!props()?.tab, (el) => el.child(div().id("as-tab").px(4).text_size(12).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .tooltip("Open as a tab (wide table)")
          .on_click(() => run("tab.new", { name: "Decisions", mod: "decisions", props: { ...(props() ?? {}), tab: true } })).child("⤢")))
        .child(div().id("reload").px(4).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => cx.spawn(async (cx) => { await this.load(); cx.notify(); })).child("↻")))
      .child(h_flex().px(12).pb(8).gap(4).flex_wrap().children(FILTERS.map(([key, label]) => {
        const on = this.filter === key;
        return div().id(`f-${key}`).px(8).h(22).flex().items_center().rounded(6).text_size(11.5)
          .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.filter = key; cx.notify(); }).child(`${label} ${count(key)}`);
      })))
      .when(Boolean(this.error), (el) => el.child(div().px(12).pb(6).text_size(11.5).text_color(t.ansi1).child(this.error)))
      .when(wide && shown.length > 0, (el) => el.child(this.columns(t)))
      .child(v_flex().id("decisions-list").flex_1().min_h(0).px(8).pb(8).gap(10).overflow_y_scrollbar()
        .when(shown.length === 0, (el) => el.child(div().p(12).text_size(12).text_color(t.dim)
          .child(this.filter === "open" ? "No open decisions. Agents add them with: hx decide add" : "Nothing here.")))
        .children(shown.map((g) => v_flex().flex_none().gap(4)
          .child(this.groupHead(t, g))
          .children(g.rows.map((r) => this.row(t, r, wide))))));
  }
}
