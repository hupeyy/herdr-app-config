// The board's Linear tab (list, Kanban board and project views, scope, assignee and status filters, status
// moves), the "Add a Linear API key" form, and the Linear issue drawer.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea } from "gpui-base";
import { shared, setShared, spaces, run, home, notify, closeOverlay, props } from "herdr";
import { snapshot } from "./data.js";
import { withLinearMoves, fetchLinearIssue, postLinearComment, saveKey, KEY_FILE } from "./linear-data.js";
import { load } from "./detail.js";
import { ago, branchName } from "./detail-data.js";
import { startSpec } from "./start.js";
import { ink, onFill } from "./colors.js";
import { brand, brandColor, LINEAR } from "./brand.js";
import { richMarkdown } from "./images.js";

const PREFS = "tasks.linear";
const VIEWS = [["list", "List"], ["board", "Board"], ["project", "Projects"]];
const SCOPES = [["cycle", "Current cycle"], ["none", "No cycle"]];
const OTHER = "Other";
const CATEGORY_TONE = { indeterminate: "working", done: "done", new: "muted" };
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ICON = (name) => (name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`);

export function prefs() {
  const p = shared(PREFS) ?? {};
  return { view: p.view ?? "list", assignees: p.assignees ?? ["me"], columns: p.columns ?? [], scopes: p.scopes ?? ["cycle"] };
}
const setPrefs = (change) => setShared(PREFS, { ...prefs(), ...change });
const toggle = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
const columnOf = (columns, x) => columns.find((c) => c.stateIds.includes(x.statusId))?.name ?? OTHER;
const initials = (name) => name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

export const linearIssues = (snap) => withLinearMoves(snap?.linear?.issues ?? []);

function filtered(snap, search) {
  const { assignees, columns: wanted, scopes } = prefs();
  const columns = snap.linear.columns ?? [];
  const q = search.trim().toLowerCase();
  return linearIssues(snap).filter((x) =>
    (!scopes.length || scopes.includes(x.scope)) &&
    (!assignees.length || assignees.some((a) => (a === "me" ? x.mine : x.assignee === a))) &&
    (!wanted.length || wanted.includes(columnOf(columns, x))) &&
    (!q || x.key.toLowerCase().includes(q) || x.summary.toLowerCase().includes(q) || x.project.toLowerCase().includes(q)));
}

// Long status names get a short pill label; the tooltip keeps the full name.
const SHORT_STATUS = { "Selected for Development": "Selected" };

const pill = (t, x) =>
  h_flex().flex_none().max_w(96).px(5).h(16).gap(4).rounded(4).items_center().text_size(10.5).font_medium()
    .bg(t[CATEGORY_TONE[x.category]] ?? t.muted).text_color(onFill(t, t[CATEGORY_TONE[x.category]] ?? t.muted))
    .when(Boolean(x.moving), (el) => el.child(div().frames(SPINNER, 80)))
    .child(div().min_w(0).truncate().child(SHORT_STATUS[x.status] ?? x.status));

const chip = (t, id, label, on, onClick, count) =>
  h_flex().id(id).h(24).px(8).gap(5).flex_none().items_center().rounded(12).text_size(11.5)
    .border_1().border_color(on ? t.accent : t.border)
    .bg(on ? t.selected : t.popover).text_color(on ? t.foreground : t.muted)
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { onClick(cx); cx.notify(); })
    .child(label)
    .when(count != null, (el) => el.child(div().text_color(t.dim).child(String(count))));

const button = (t, id, label, onClick, { primary = false, disabled = false, icon = null } = {}) =>
  h_flex().id(id).h(30).px(12).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
    .bg(primary ? t.solid : t.surface).text_color(primary ? t.solid_foreground : t.foreground)
    .border_1().border_color(primary ? t.solid : t.border)
    .when(disabled, (el) => el.opacity(0.5))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(13)))
    .child(label);

// ---- API key ----

// The key field and Save button. view.linearKey is a masked InputState.
export function keyForm(view, t, { replacing = false } = {}) {
  const busy = view.linearKeyBusy;
  const save = (cx) => {
    const key = view.linearKey.value().trim();
    if (!key || busy) return;
    view.linearKeyBusy = true;
    view.linearKeyError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const name = await saveKey(key);
        view.linearKey.set_value("");
        view.linearKeyOpen = false;
        notify({ title: "Linear connected", body: name ? `Signed in as ${name}.` : "The key works.", level: "success", timeout: 3000 });
        view.reload(cx);
      } catch (e) {
        view.linearKeyError = String(e.message ?? e);
      }
      view.linearKeyBusy = false;
      cx.notify();
    });
  };
  return v_flex().gap(6)
    .child(h_flex().gap(8).items_center()
      .child(h_flex().w(360).h(30).px(8).items_center().rounded(7).border_1().border_color(t.input)
        .child(Input.new(view.linearKey).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(button(t, "linear-key-save", busy ? "Checking…" : replacing ? "Replace key" : "Save key", save, { primary: true, disabled: busy })))
    .when(Boolean(view.linearKeyError), (el) => el.child(div().text_size(11.5).text_color(ink(t, "blocked", t.popover)).child(view.linearKeyError)));
}

function keyPanel(view, t, refused) {
  const tildePath = KEY_FILE.replace(home(), "~");
  return v_flex().p(24).gap(10).max_w(640)
    .child(h_flex().gap(8).items_center()
      .child(brand(t, "linear", 18, t.popover))
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Add a Linear API key")))
    .when(Boolean(refused), (el) => el.child(div().text_size(12.5).text_color(ink(t, "blocked", t.popover)).child(
      "Linear refused the saved key (revoked or mistyped). Paste a new one.")))
    .child(div().text_size(12.5).text_color(t.muted).child(
      "In Linear, open Settings, then Security & access, and create a personal API key. Paste it here."))
    .child(div().text_size(12).text_color(t.dim).child(
      `It is saved to ${tildePath} (only you can read it) and sent only to api.linear.app. `
      + "A LINEAR_API_KEY environment variable or a keychain item named \"linear\" works too."))
    .child(keyForm(view, t));
}

// ---- Toolbar and lists ----

export function linearToolbar(view, t, snap) {
  const p = prefs();
  const all = linearIssues(snap);
  const columns = snap?.linear?.columns ?? [];
  const names = [...columns.map((c) => c.name).filter((n) => all.some((x) => columnOf(columns, x) === n)), ...(all.some((x) => columnOf(columns, x) === OTHER) ? [OTHER] : [])];
  const people = [...new Set(all.map((x) => x.assignee))].filter((n) => !all.some((x) => x.mine && x.assignee === n)).sort();
  const countBy = (pred) => all.filter(pred).length;
  return v_flex().px(14).pt(8).pb(6).gap(6).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().gap(8).items_center()
      .child(h_flex().gap(2).p(2).rounded(8).bg(t.surface).children(VIEWS.map(([id, label]) =>
        div().id(`lview-${id}`).px(10).h(24).rounded(6).flex().items_center().cursor_pointer()
          .text_color(p.view === id ? t.foreground : t.muted).when(p.view === id, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { setPrefs({ view: id }); cx.notify(); })
          .child(label))))
      .child(h_flex().flex_1().h(28).px(8).gap(6).items_center().rounded(7).border_1().border_color(view.searchFocused ? t.accent : t.input)
        .child(svg("mods/workspace-chrome/search.svg").size(13).text_color(t.dim))
        .child(Input.new(view.linearSearch).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .when(Boolean(snap?.linear?.truncated), (el) => el.child(div().flex_none().text_size(11).text_color(ink(t, "blocked", t.popover))
        .tooltip("Linear has more issues than the Tasks board fetches. Older ones are missing.").child("Partial list")))
      .child(div().max_w(320).truncate().text_size(11).text_color(t.dim).child(snap?.linear?.cycle || "No active cycle")))
    .child(h_flex().gap(4).items_center()
      .child(div().w(64).flex_none().text_size(11).text_color(t.dim).child("Scope"))
      .children(SCOPES.map(([id, label]) => chip(t, `lsc-${id}`, label, p.scopes.includes(id), () => setPrefs({ scopes: toggle(p.scopes, id) }),
        countBy((x) => x.scope === id))))
      .when(p.scopes.length > 0, (el) => el.child(chip(t, "lsc-all", "Both", false, () => setPrefs({ scopes: [] })))))
    .child(h_flex().gap(4).items_center().overflow_x_scrollbar()
      .child(div().w(64).flex_none().text_size(11).text_color(t.dim).child("Assignee"))
      .child(chip(t, "las-me", "Me", p.assignees.includes("me"), () => setPrefs({ assignees: toggle(p.assignees, "me") }), countBy((x) => x.mine)))
      .children(people.map((n) => chip(t, `las-${n}`, n === "Unassigned" ? n : initials(n) + " " + n.split(" ")[0], p.assignees.includes(n),
        () => setPrefs({ assignees: toggle(p.assignees, n) }), countBy((x) => x.assignee === n))))
      .when(p.assignees.length > 0, (el) => el.child(chip(t, "las-all", "Everyone", false, () => setPrefs({ assignees: [] })))))
    .child(h_flex().gap(4).items_center().overflow_x_scrollbar()
      .child(div().w(64).flex_none().text_size(11).text_color(t.dim).child("Status"))
      .children(names.map((c) => chip(t, `lcol-${c}`, c, p.columns.includes(c), () => setPrefs({ columns: toggle(p.columns, c) }),
        countBy((x) => columnOf(columns, x) === c))))
      .when(p.columns.length > 0, (el) => el.child(chip(t, "lcol-all", "Any status", false, () => setPrefs({ columns: [] })))));
}

const target = (x) => ({ kind: "linear", key: x.key, url: x.url });

// The columns an issue can move to: its own team's states.
const movesFor = (columns, x) => columns.filter((c) => c.byTeam?.[x.teamId] && !c.stateIds.includes(x.statusId));

function row(view, t, snap, x, { showProject }) {
  const picking = view.picking === `l-${x.key}`;
  const columns = snap.linear.columns ?? [];
  const line = h_flex().id(`li-${x.key}`).px(8).h(28).flex_none().gap(8).items_center().rounded(7)
    .cursor_pointer().hover((s) => s.bg(t.hover)).when(picking, (el) => el.bg(t.raised))
    .on_click((_e, cx) => view.openDetail(target(x), cx))
    .child(div().w(84).flex_none().text_color(t.dim).child(x.key))
    .child(div().w(54).flex_none().text_size(10.5).text_color(t.dim).child(x.scope === "none" ? "No cycle" : ""))
    // Only the pill changes the status; the rest of the cell opens the issue like the row.
    .child(h_flex().w(100).flex_none().child(pill(t, x).id(`lst-${x.key}`).cursor_pointer().tooltip(`${x.status}: click to change`)
      .on_click((_e, cx) => { cx.stop_propagation(); view.picking = picking ? null : `l-${x.key}`; cx.notify(); })))
    .child(div().w(30).flex_none().text_size(11).text_color(t.muted).tooltip(x.assignee).child(initials(x.assignee)))
    .child(div().w(60).flex_none().text_color(x.urgent ? ink(t, "blocked", t.popover) : t.muted).child(x.priority))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.summary))
    .when(showProject && Boolean(x.project), (el) => el.child(div().max_w(220).flex_none().truncate().text_size(11).text_color(t.dim).child(x.project)))
    .child(div().id(`lweb-${x.key}`).flex_none().p(2).rounded(4).opacity(0.75).tooltip("Open in Linear")
      .hover((s) => s.opacity(1).bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(x.url); })
      .child(brand(t, "linear", 12, t.popover)));
  if (!picking) return [line];
  const picker = h_flex().pl(154).pr(8).pb(6).pt(2).gap(4).flex_none().flex_wrap()
    .child(div().text_size(11).text_color(t.dim).mr(4).child("Move to"))
    .children(movesFor(columns, x).map((c) =>
      chip(t, `lmv-${x.key}-${c.name}`, c.name, false, (cx) => { view.picking = null; view.moveLinear(x, c, cx); })));
  return [line, picker];
}

function groupHeader(view, t, id, label, count, tone) {
  const open = !view.folded.has(id);
  return h_flex().id(id).px(8).pt(10).h(30).flex_none().gap(6).items_center().text_size(11.5).font_medium().cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => { open ? view.folded.add(id) : view.folded.delete(id); cx.notify(); })
    .child(svg(`mods/workspace-chrome/${open ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none().text_color(t.dim))
    .child(div().truncate().text_color(tone ? ink(t, tone, t.popover) : t.dim).child(label))
    .child(div().text_color(t.dim).child(String(count)));
}

function listView(view, t, snap, issues) {
  const columns = snap.linear.columns ?? [];
  const groups = [...columns.map((c) => c.name), OTHER]
    .map((name) => ({ name, items: issues.filter((x) => columnOf(columns, x) === name) })).filter((g) => g.items.length);
  // Done and canceled lanes start folded, once.
  for (const g of groups) {
    const id = `lls-${g.name}`;
    if (view.linearSeen?.has(id)) continue;
    (view.linearSeen ??= new Set()).add(id);
    if (g.items.every((x) => x.category === "done")) view.folded.add(id);
  }
  return groups.flatMap((g) => [
    groupHeader(view, t, `lls-${g.name}`, g.name, g.items.length, CATEGORY_TONE[g.items[0].category]),
    ...(view.folded.has(`lls-${g.name}`) ? [] : g.items.flatMap((x) => row(view, t, snap, x, { showProject: true }))),
  ]);
}

function projectView(view, t, snap, issues) {
  const by = new Map();
  for (const x of issues) by.set(x.project || "", [...(by.get(x.project || "") ?? []), x]);
  return [...by.entries()].sort(([a, ai], [b, bi]) => (!a) - (!b) || bi.length - ai.length).flatMap(([name, items]) => {
    const id = `lpr-${name || "none"}`;
    const done = items.filter((x) => x.category === "done").length;
    return [
      groupHeader(view, t, id, `${name || "No project"}  ·  ${done}/${items.length} done`, items.length, name ? "accent" : null),
      ...(view.folded.has(id) ? [] : items.flatMap((x) => row(view, t, snap, x, { showProject: false }))),
    ];
  });
}

// Kanban: one column per workflow state that holds an issue (plus the started and unstarted ones).
function boardView(view, t, snap, issues) {
  const all = snap.linear.columns ?? [];
  const columns = all.filter((c) => ["unstarted", "started"].includes(c.type) || issues.some((x) => columnOf(all, x) === c.name));
  const card = (x) => v_flex().id(`lcard-${x.key}`).p(8).gap(5).flex_none().rounded(8).border_1()
    .border_color(view.dragging?.key === x.key ? t.accent : t.border).bg(t.surface)
    .when(view.dragging?.key === x.key, (el) => el.opacity(0.55))
    .cursor_pointer().hover((s) => s.border_color(t.input))
    .on_mouse_down("left", (_e, cx) => { view.dragging = x; cx.notify(); })
    .on_click((_e, cx) => view.openDetail(target(x), cx))
    .child(h_flex().gap(6).items_center().text_size(11)
      .child(div().text_color(t.dim).child(x.key))
      .when(x.scope === "none", (el) => el.child(div().px(5).h(16).rounded(8).items_center().bg(t.raised).text_size(10).text_color(t.muted).child("No cycle")))
      .when(Boolean(x.moving), (el) => el.child(div().text_color(ink(t, "working", t.surface)).frames(SPINNER, 80)))
      .child(div().flex_1())
      .child(div().text_color(x.urgent ? ink(t, "blocked", t.surface) : t.dim).child(x.priority))
      .when(!x.mine, (el) => el.child(div().id(`lcas-${x.key}`).text_color(t.muted).tooltip(x.assignee).child(initials(x.assignee)))))
    .child(div().text_size(12.5).text_color(t.foreground).child(x.summary))
    .when(Boolean(x.project), (el) => el.child(div().text_size(11).truncate().text_color(t.dim).child(x.project)));
  return h_flex().id("lkanban").size_full().min_h(0).gap(10).px(4).pb(4).overflow_x_scrollbar()
    .on_mouse_up("left", (_e, cx) => { view.dragging = null; view.dropTarget = null; cx.notify(); })
    .children(columns.map((c) => {
      const items = issues.filter((x) => columnOf(all, x) === c.name);
      const drop = view.dragging && view.dropTarget === c.name && movesFor(all, view.dragging).includes(c);
      return v_flex().id(`lkcol-${c.name}`).w(250).flex_none().h_full().min_h(0).rounded(10).p(6).gap(6)
        .bg(drop ? t.selected : t.canvas).border_1().border_color(drop ? t.accent : t.border)
        .on_hover((on, cx) => { if (on) view.dropTarget = c.name; else if (view.dropTarget === c.name) view.dropTarget = null; cx.notify(); })
        .on_mouse_up("left", (_e, cx) => {
          const x = view.dragging;
          if (x && movesFor(all, x).includes(c)) view.moveLinear(x, c, cx);
          view.dragging = null; view.dropTarget = null;
          cx.notify();
        })
        .child(h_flex().px(4).h(22).gap(6).items_center().flex_none().text_size(11.5).font_medium()
          .child(div().text_color(t.muted).child(c.name.toUpperCase()))
          .child(div().text_color(t.dim).child(String(items.length))))
        .child(v_flex().id(`lkcards-${c.name}`).flex_1().min_h(0).gap(6).overflow_y_scrollbar().children(items.map(card)));
    }));
}

export function linearBody(view, t, snap) {
  if (snap?.linear?.needsKey) return keyPanel(view, t, snap.linear.refused);
  if (!snap?.linear?.columns) {
    const error = snap?.errors?.find((e) => e.startsWith("Linear:"));
    return div().p(12).text_color(error ? ink(t, "blocked", t.popover) : t.dim).child(error ?? "Loading Linear…");
  }
  const issues = filtered(snap, view.linearSearch.value());
  if (!issues.length) return div().p(12).text_color(t.dim).child(linearIssues(snap).length ? "No issues match these filters." : "No Linear issues in your teams.");
  const { view: mode } = prefs();
  if (mode === "board") return boardView(view, t, snap, issues);
  const rows = mode === "project" ? projectView(view, t, snap, issues) : listView(view, t, snap, issues);
  return v_flex().id("linear-list").size_full().min_h(0).px(10).pb(10).overflow_y_scrollbar().children(rows);
}

// ---- Issue drawer ----

const sidebarAction = (t, id, label, icon, onClick, tint) =>
  h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).text_size(12).text_color(t.muted)
    .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => onClick(cx))
    .child(svg(ICON(icon)).size(13).flex_none().when(Boolean(tint), (el) => el.text_color(tint)))
    .child(div().truncate().child(label));

function copy(cx, text, what) {
  cx.write_to_clipboard(text);
  notify({ title: `Copied ${what}`, body: text.length > 90 ? `${text.slice(0, 90)}…` : text, level: "success", timeout: 2500 });
}

// Like the Jira drawer's Start workspace: a dev workspace named after the key, in the active root.
function startWorkspace(issue) {
  const active = spaces().find((s) => s.active);
  const root = (shared("roots") ?? []).find((r) => r.id === (shared("space.root") ?? {})[active?.id]);
  const spec = startSpec({ kind: "ticket", key: issue.key, summary: issue.summary, url: issue.url }, root?.folder ?? `${home()}/dev`);
  const existing = spaces().find((s) => s.name === spec.name);
  if (existing) run("space.select", { id: existing.id });
  else {
    setShared("space.pending", { before: spaces().map((s) => s.id), root: root?.id ?? null, icon: LINEAR, at: Date.now() });
    run("space.new", spec);
  }
  if (props()?.overlay) closeOverlay(props().overlay);
}

const agentPrompt = (x) => `Work on Linear issue ${x.key}: ${x.summary}\n\n${x.url}\n\n${x.description}`;

export function linearDrawer(view, t, cx, key) {
  const entry = load(view, cx, `linear:${key}`, () => fetchLinearIssue(key));
  const snap = snapshot();
  const shell = v_flex().id("ldrawer").flex_1().min_w(0).h_full().min_h(0).bg(t.popover).border_color(t.border);
  const closeX = div().id("ldrawer-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().tooltip("Close this tab")
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => view.closeTab(view.detail, cx))
    .child(svg(ICON("x")).size(14));
  if (!entry.data) {
    return shell.child(h_flex().p(16).justify_between()
      .child(div().text_color(entry.error ? ink(t, "blocked", t.popover) : t.dim).child(entry.error ?? `Loading ${key}…`))
      .child(closeX));
  }
  const issue = withLinearMoves([entry.data])[0];
  const columns = snap?.linear?.columns ?? [];
  const picking = view.picking === `ldrawer-${key}`;
  const textWidth = Math.max(200, (view.size?.width ?? 1400) - 220 - 40);
  const tone = CATEGORY_TONE[issue.category];

  const header = v_flex().px(16).pt(12).pb(10).gap(6).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.dim)
      .child(brand(t, "linear", 13, t.popover))
      .child(div().text_color(t.muted).child(issue.key)).child(div().child(issue.assignee))
      .child(div().child(issue.team)).child(div().child(ago(issue.updated)))
      .child(div().flex_1())
      .child(button(t, "lstart", "Start workspace", () => startWorkspace(issue), { primary: true, icon: "chevron-right" }))
      .child(closeX))
    .child(div().text_size(18).font_semibold().text_color(t.foreground).child(issue.summary))
    .child(h_flex().gap(8).items_center().pt(4)
      .child(h_flex().id("ldrawer-status").h(28).px(10).gap(6).items_center().rounded(7).cursor_pointer()
        .bg(t[tone] ?? t.muted).text_color(onFill(t, t[tone] ?? t.muted)).hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => { view.picking = picking ? null : `ldrawer-${key}`; cx.notify(); })
        .child(div().font_medium().child(issue.moving ? `${issue.status} …` : issue.status))
        .child(svg(ICON("chevron-down")).size(11)))
      .when(Boolean(issue.priority), (el) => el.child(div().text_size(12).text_color(issue.urgent ? ink(t, "blocked", t.popover) : t.muted).child(issue.priority)))
      .child(div().px(10).h(28).flex().items_center().rounded(7).border_1().border_color(t.border).text_size(12.5).child(issue.assignee))
      .when(Boolean(issue.cycle), (el) => el.child(div().text_size(12).text_color(t.muted).child(issue.cycle)))
      .when(issue.estimate != null, (el) => el.child(div().text_size(12).text_color(t.muted).child(`Estimate ${issue.estimate}`)))
      .children(issue.labels.map((l) => div().px(8).h(22).flex().items_center().rounded(11).bg(t.raised).text_size(11).text_color(t.muted).child(l))))
    .when(picking, (el) => el.child(h_flex().gap(4).flex_wrap().pt(4)
      .child(div().text_size(11).text_color(t.dim).mr(4).child("Move to"))
      .children(movesFor(columns, issue).map((c) =>
        div().id(`ldmv-${c.name}`).h(24).px(9).flex().items_center().rounded(12).border_1().border_color(t.border).text_size(11.5)
          .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { view.picking = null; view.moveLinear(issue, c, cx); })
          .child(c.name)))));

  const body = v_flex().id("ldrawer-body").flex_1().min_w(0).min_h(0).px(16).py(12).gap(14).overflow_y_scrollbar()
    .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
      .child(div().text_color(t.muted).font_medium().child(issue.team))
      .when(Boolean(issue.reporter), (el) => el.child(div().child(`created by ${issue.reporter}`)))
      .when(Boolean(issue.project), (el) => el.child(div().truncate().child(`· ${issue.project}`)))
      .when(Boolean(issue.parent), (el) => el.child(div().truncate().child(`· sub-issue of ${issue.parent.key} ${issue.parent.summary}`))))
    .child(div().text_size(13).text_color(t.foreground).child(richMarkdown(t, `ldesc-${key}`, issue.description, "linear", textWidth)))
    .child(div().text_size(12).font_medium().text_color(t.dim).pt(6).child(`Comments ${issue.comments.length}`))
    .children(issue.comments.map((c) => v_flex().gap(4).p(10).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(8).text_size(11.5).child(div().font_medium().text_color(t.foreground).child(c.author)).child(div().text_color(t.dim).child(ago(c.created))))
      .child(div().text_size(12.5).text_color(t.foreground).child(richMarkdown(t, `lcm-${c.id}`, c.body, "linear", textWidth - 22)))));

  const side = v_flex().w(220).flex_none().h_full().px(8).py(12).gap(2).border_l(1).border_color(t.border)
    .child(sidebarAction(t, "la-open", "Open in Linear", LINEAR, (cx) => cx.open_url(issue.url), brandColor(t, "linear", t.popover)))
    .child(sidebarAction(t, "la-url", "Copy URL", "file-text", (cx) => copy(cx, issue.url, "URL")))
    .child(sidebarAction(t, "la-key", "Copy key", "file-text", (cx) => copy(cx, key, "key")))
    .child(sidebarAction(t, "la-branch", "Copy branch name", "git-branch", (cx) => copy(cx, issue.branch || branchName(issue, ""), "branch name")))
    .child(sidebarAction(t, "la-prompt", "Copy prompt", "square-pen", (cx) => copy(cx, agentPrompt(issue), "prompt")));

  const sending = view.commentBusy === key;
  const composer = h_flex().p(10).gap(8).flex_none().items_end().border_t(1).border_color(t.border)
    .child(div().flex_1().min_w(0).child(Textarea.new(view.linearComment).w_full().text_size(12.5)))
    .child(button(t, "lcomment-send", sending ? "Sending…" : "Comment", (cx) => {
      const text = view.linearComment.value().trim();
      if (!text) return;
      view.commentBusy = key;
      cx.spawn(async (cx) => {
        try {
          await postLinearComment(issue.id, text);
          view.linearComment.set_value("");
          view.details.get(`linear:${key}`).stale = true;
        } catch (e) {
          notify({ title: `Comment not posted on ${key}`, body: String(e.message ?? e), level: "error" });
        }
        view.commentBusy = null;
        cx.notify();
      });
    }, { disabled: sending }));

  return shell.child(header).child(h_flex().flex_1().min_h(0).child(body).child(side)).child(composer);
}
