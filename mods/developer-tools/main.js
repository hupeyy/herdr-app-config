// Developer tools (ctrl-shift-d): local dev servers, the side panel's switches, and QA proofs for review.
// props.view "compact" is the side panel's Servers item: dots and links only.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, closeOverlay, run, shared, setShared, layout, focused, notify, window, checking } from "herdr";
import { initProofs, proofsSection, pendingProofs } from "./proofs.js";
import { APPS, SERVERS, url, probe, worktrees, treeName, start, stop, restart, openInChrome, openInHerdr } from "./servers.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const REFRESH = "mods/tasks/icons/refresh-cw.svg";
// A web server compiles for a while; an API also builds first.
const START_LIMIT = { web: 120000, API: 180000 };
const HIDDEN = "sidepanel.hidden";
const SHOW_SERVERS = "sidepanel.servers";
// The side panel's latency bars: 24 samples at 5 s = the last 2 minutes. Slower than SLOW_MS is amber.
const BARS = 24;
const SLOW_MS = 1000;
const PANEL_ITEMS = [["files", "Files"], ["linear", "Linear"], ["jira", "Jira"], ["github", "GitHub"], ["learn", "Learn"], ["decisions", "Decisions"]];

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
}

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const age = (sec) => (sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m`
  : sec < 86400 ? `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m` : `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`);

export default class DeveloperTools extends View {
  init(p, cx) {
    this.compact = props()?.view === "compact";
    this.section = localStorage.getItem("section") ?? "servers";
    this.status = {};
    this.selected = new Set();
    this.choice = JSON.parse(localStorage.getItem("checkout") ?? "{}");  // repo -> checkout path
    this.trees = {};       // repo -> [paths]
    this.picker = null;    // server id whose checkout list is open
    this.starting = {};    // id -> deadline
    this.errors = {};      // id -> text
    this.busy = {};        // id -> true while an action runs
    this.history = {};     // id -> last BARS samples: ms, "silent" (listening, no answer), or null (down)
    this.last = 0;
    if (!this.compact) initProofs(this, cx);
    if (checking()) return;
    this.refresh(cx);
    if (!this.compact) this.loadTrees(cx);
    // Poll every 5 s while the window shows, every 30 s while it is hidden.
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false && Date.now() - this.last < 30000) return;
      // The side panel item only polls while it is the panel's shown item.
      if (this.compact && (find(layout(), "panel")?.hidden || find(layout(), "panel-body")?.active !== "servers")) return;
      this.refresh(cx);
    });
  }

  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        this.status = await probe();
        this.last = Date.now();
        for (const s of SERVERS) {
          const st = this.status[s.id];
          const h = (this.history[s.id] ??= []);
          h.push(!st?.up ? null : st.ms ?? "silent");
          if (h.length > BARS) h.shift();
        }
        for (const [id, until] of Object.entries(this.starting)) {
          const s = SERVERS.find((x) => x.id === id);
          if (this.status[id]?.up) delete this.starting[id];
          else if (Date.now() > until) {
            delete this.starting[id];
            this.fail(s, `not listening on ${s.port} after ${START_LIMIT[s.name] / 1000 || 120} s; read its pane`);
          }
        }
      } finally {
        this.refreshing = false;
        cx.notify();
      }
    });
  }

  loadTrees(cx) {
    cx.spawn(async (cx) => {
      for (const repo of new Set(SERVERS.filter((s) => s.repo).map((s) => s.repo))) this.trees[repo] = await worktrees(repo);
      cx.notify();
    });
  }

  fail(s, text) {
    this.errors[s.id] = text;
    if (!this.compact) notify({ title: `${s.id}: ${text}`, level: "error" });
  }

  checkoutOf(s) {
    const base = this.trees[s.repo]?.[0];
    const chosen = this.choice[s.repo];
    return chosen && this.trees[s.repo]?.includes(chosen) ? chosen : base;
  }

  // Runs one server action; the row shows busy, then the error if it threw.
  act(s, cx, fn) {
    if (this.busy[s.id]) return;
    this.busy[s.id] = true;
    delete this.errors[s.id];
    cx.notify();
    cx.spawn(async (cx) => {
      try { await fn(); } catch (e) { this.fail(s, String(e?.message ?? e)); delete this.starting[s.id]; }
      delete this.busy[s.id];
      this.refresh(cx);
      cx.notify();
    });
  }

  startOne(s, cx) {
    const path = this.checkoutOf(s);
    if (!path) return this.fail(s, "checkouts are still loading; try again");
    this.act(s, cx, async () => {
      await start(s, path, this.status[s.id]);
      this.starting[s.id] = Date.now() + (START_LIMIT[s.name] ?? 120000);
    });
  }

  startMany(ids, cx) {
    // One at a time: two starts in the same tab would race for its free pane.
    cx.spawn(async (cx) => {
      for (const id of ids) {
        const s = SERVERS.find((x) => x.id === id);
        if (s.statusOnly || this.status[id]?.up || this.starting[id]) continue;
        const path = this.checkoutOf(s);
        if (!path) { this.fail(s, "checkouts are still loading; try again"); continue; }
        this.busy[id] = true; delete this.errors[id]; cx.notify();
        try {
          await start(s, path, this.status[id]);
          this.starting[id] = Date.now() + (START_LIMIT[s.name] ?? 120000);
        } catch (e) { this.fail(s, String(e?.message ?? e)); }
        delete this.busy[id];
        cx.notify();
      }
      this.selected.clear();
      this.refresh(cx);
    });
  }

  // --- Pieces -----------------------------------------------------------------------------

  state(s) {
    const st = this.status[s.id];
    if (this.busy[s.id] || this.starting[s.id]) return ["starting", theme().blocked];
    if (!this.last) return ["checking", theme().dim];
    if (st?.up) return ["up", theme().done];
    return ["down", theme().ansi1];
  }

  button(id, label, onClick, opts = {}) {
    const t = theme();
    return div().id(id).h(24).px(8).flex_none().flex().items_center().rounded(6).text_size(11.5)
      .border_1().border_color(opts.primary ? t.solid : t.border).bg(opts.primary ? t.solid : t.popover)
      .text_color(opts.primary ? t.solid_foreground : t.muted)
      .cursor_pointer().hover((st) => st.bg(opts.primary ? t.solid : t.hover).text_color(opts.primary ? t.solid_foreground : t.foreground))
      .role("button").accessibility_label(opts.label ?? label)
      .when(Boolean(opts.tooltip), (el) => el.tooltip(opts.tooltip))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  box(id, on, label, onClick) {
    const t = theme();
    return div().id(id).size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1()
      .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.popover).cursor_pointer()
      .role("check_box").accessibility_label(`${label} ${on ? "selected" : "not selected"}`)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .when(on, (el) => el.child(svg(ICON("check")).size(10).text_color(t.accent_foreground)));
  }

  linkChip(s, compact) {
    const t = theme();
    return h_flex().gap(4).items_center().flex_none()
      .child(div().id(`link-${s.id}`).text_size(compact ? 11.5 : 12).text_color(t.accent).cursor_pointer()
        .hover((st) => st.underline()).tooltip(`Open ${url(s)} in Chrome`)
        .role("link").accessibility_label(`Open ${s.id} in Chrome`)
        .on_click((_e, cx) => { cx.stop_propagation(); cx.spawn(async () => openInChrome(s)); })
        .child(`localhost:${s.port}`))
      .child(div().id(`herdr-${s.id}`).size(18).flex().items_center().justify_center().rounded(4).cursor_pointer()
        .text_color(t.dim).hover((st) => st.bg(t.hover).text_color(t.foreground))
        .tooltip("Open in the herdr browser").role("button").accessibility_label(`Open ${s.id} in the herdr browser`)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          cx.spawn(async (cx) => {
            try { await openInHerdr(s, focused()?.space); } catch (e) { this.fail(s, String(e?.message ?? e)); cx.notify(); }
          });
        })
        .child(svg(ICON("monitor")).size(12)));
  }

  serverRow(s) {
    const t = theme();
    const st = this.status[s.id] ?? {};
    const [word, color] = this.state(s);
    const startable = !s.statusOnly && !st.up && !this.starting[s.id] && !this.busy[s.id];
    const path = this.checkoutOf(s);
    const detail = st.up
      ? [st.checkout, st.owner ? st.owner.where : `pid ${st.pid}`, st.health].filter(Boolean).join(" · ")
      : s.statusOnly ? "status only" : path ? `will start from ${treeName(path, s.repo)}` : "";
    const row = h_flex().id(`row-${s.id}`).min_h(34).px(10).gap(10).items_center().rounded(6).hover((x) => x.bg(t.hover))
      .child(s.statusOnly ? div().size(14).flex_none()
        : this.box(`sel-${s.id}`, this.selected.has(s.id), s.id, (cx) => {
          if (this.selected.has(s.id)) this.selected.delete(s.id); else this.selected.add(s.id);
          cx.notify();
        }))
      .child(div().size(8).flex_none().rounded(4).bg(color))
      .child(div().w(96).flex_none().text_size(12.5).text_color(t.foreground).child(s.name))
      .child(div().w(64).flex_none().text_size(11.5).text_color(color).child(word))
      .child(div().w(150).flex_none().child(this.linkChip(s, false)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(detail))
      .when(!s.statusOnly && !st.up && this.trees[s.repo]?.length > 1, (el) => el.child(
        this.button(`pick-${s.id}`, `${treeName(path, s.repo)} ▾`, (cx) => { this.picker = this.picker === s.id ? null : s.id; cx.notify(); },
          { tooltip: "Pick the checkout to start from", label: `Checkout for ${s.id}` })))
      .when(startable, (el) => el.child(this.button(`start-${s.id}`, "Start", (cx) => this.startOne(s, cx), { primary: true, label: `Start ${s.id}` })))
      .when(st.mine && !this.busy[s.id], (el) => el
        .child(this.button(`restart-${s.id}`, "Restart", (cx) => this.act(s, cx, async () => {
          await restart(s, this.checkoutOf(s));
          this.starting[s.id] = Date.now() + (START_LIMIT[s.name] ?? 120000);
        }), { label: `Restart ${s.id}` }))
        .child(this.button(`stop-${s.id}`, "Stop", (cx) => this.act(s, cx, () => stop(s)), { label: `Stop ${s.id}` })));
    const parts = [row];
    if (this.errors[s.id]) parts.push(div().pl(58).pr(10).pb(4).text_size(11.5).text_color(t.ansi1).child(this.errors[s.id]));
    if (this.picker === s.id) {
      parts.push(v_flex().ml(58).mr(10).mb(6).p(4).gap(2).rounded(6).border_1().border_color(t.border).bg(t.popover)
        .children((this.trees[s.repo] ?? []).map((p, i) => h_flex().id(`tree-${s.id}-${i}`).h(24).px(8).gap(8).items_center().rounded(4)
          .cursor_pointer().hover((x) => x.bg(t.hover)).bg(p === path ? t.selected : t.popover)
          .text_size(12).text_color(p === path ? t.foreground : t.muted)
          .on_click((_e, cx) => {
            this.choice[s.repo] = p;
            localStorage.setItem("checkout", JSON.stringify(this.choice));
            this.picker = null;
            cx.notify();
          })
          .child(treeName(p, s.repo)).child(div().text_color(t.dim).truncate().child(p)))));
    }
    return v_flex().children(parts);
  }

  appGroup(app) {
    const t = theme();
    const list = SERVERS.filter((s) => s.app === app.id);
    const startable = list.filter((s) => !s.statusOnly);
    const all = startable.length > 0 && startable.every((s) => this.selected.has(s.id));
    const down = startable.filter((s) => !this.status[s.id]?.up && !this.starting[s.id] && !this.busy[s.id]).map((s) => s.id);
    return v_flex().gap(2).pb(10)
      .child(h_flex().h(30).px(10).gap(10).items_center()
        .child(this.box(`app-${app.id}`, all, app.name, (cx) => {
          for (const s of startable) all ? this.selected.delete(s.id) : this.selected.add(s.id);
          cx.notify();
        }))
        .child(div().flex_1().text_size(12).text_color(t.muted).child(app.name))
        .when(down.length > 1, (el) => el.child(this.button(`start-app-${app.id}`, `Start ${down.length}`, (cx) => this.startMany(down, cx),
          { label: `Start every stopped ${app.name} server` }))))
      .children(list.map((s) => this.serverRow(s)));
  }

  serversSection() {
    const t = theme();
    const picked = [...this.selected];
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(40).px(18).gap(8).items_center().border_b(1).border_color(t.border)
        .child(this.button("start-selected", picked.length ? `Start selected (${picked.length})` : "Start selected",
          (cx) => picked.length && this.startMany(picked, cx), { primary: picked.length > 0 }))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.last ? `Checked ${time(this.last)}` : "Checking…"))
        .child(div().id("refresh").size(24).flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("Check again").role("button").accessibility_label("Check servers again")
          .on_click((_e, cx) => { this.refresh(cx); this.loadTrees(cx); })
          .child(svg(REFRESH).size(13))))
      .child(v_flex().id("servers-list").flex_1().min_h(0).px(8).py(10).overflow_y_scrollbar().children(APPS.map((a) => this.appGroup(a))))
      .child(div().px(18).py(8).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child("Start types into the servers space (one tab per app). Stop and Restart show only for servers started there."));
  }

  // --- Side panel -------------------------------------------------------------------------

  toggleRow(id, label, on, flip, note) {
    const t = theme();
    return h_flex().id(`side-${id}`).h(34).px(12).gap(10).items_center().rounded(8).border_1()
      .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.popover).cursor_pointer().hover((x) => x.bg(t.hover))
      .role("switch").accessibility_label(`${label} ${on ? "on" : "off"}`)
      .on_click((_e, cx) => { flip(); cx.notify(); })
      .child(div().flex_1().text_size(12.5).text_color(on ? t.foreground : t.muted).child(label))
      .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(t.dim).child(note)))
      .child(h_flex().w(30).h(16).p(2).flex_none().rounded(8).bg(on ? t.accent : t.raised).border_1().border_color(on ? t.accent : t.input)
        .when(on, (el) => el.justify_end())
        .child(div().size(10).rounded(5).bg(on ? t.accent_foreground : t.muted)))
      .child(div().w(24).text_size(11).text_color(on ? t.foreground : t.dim).child(on ? "On" : "Off"));
  }

  // Hides the panel when the item it shows was just switched off.
  leavePanel(id) {
    const panel = find(layout(), "panel"), body = find(layout(), "panel-body");
    if (panel && !panel.hidden && body?.active === id) run("layout.hide", { id: "panel" });
  }

  sidePanelSection() {
    const t = theme();
    const hidden = shared(HIDDEN) ?? [];
    const integrations = { github: true, jira: false, linear: true, ...(shared("tasks.integrations") ?? {}) };
    const status = find(layout(), "status");
    const rows = PANEL_ITEMS.map(([id, label]) => this.toggleRow(id, label, !hidden.includes(id), () => {
      const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
      setShared(HIDDEN, next);
      if (next.includes(id)) this.leavePanel(id);
    }, id in integrations && !integrations[id] ? "integration off in Tasks" : null));
    rows.push(this.toggleRow("usage", "Usage (bottom bar)", Boolean(status) && !status.hidden,
      () => run(status?.hidden ? "layout.show" : "layout.hide", { id: "status" }), status ? null : "not in this layout"));
    const servers = Boolean(shared(SHOW_SERVERS));
    rows.push(this.toggleRow("servers", "Servers (latency and uptime)", servers, () => {
      setShared(SHOW_SERVERS, !servers);
      if (servers) this.leavePanel("servers");
    }));
    return v_flex().id("side-list").flex_1().min_h(0).px(18).py(14).gap(8).overflow_y_scrollbar()
      .child(div().text_size(11.5).text_color(t.dim).pb(4).child("Choose what the right panel's buttons show. Changes apply at once and are kept."))
      .children(rows);
  }

  // --- Views ------------------------------------------------------------------------------

  compactView() {
    const t = theme();
    return v_flex().size_full().bg(t.surface).p(10).gap(2)
      .child(h_flex().h(28).px(4).items_center()
        .child(div().flex_1().text_size(12).text_color(t.muted).child("Servers"))
        .child(this.button("open-tools", "Developer tools", () => run("mod.open", { name: "developer-tools" }))))
      .child(v_flex().id("compact-list").flex_1().min_h(0).overflow_y_scrollbar().children(SERVERS.map((s) => {
        const [word, color] = this.state(s);
        const app = APPS.find((a) => a.id === s.app);
        const name = div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(`${app.name.replace(/ \(.*\)$/, "")} ${s.name}`);
        const dot = div().size(8).flex_none().rounded(4).bg(color).tooltip(word);
        const st = this.status[s.id];
        const small = (w, text, color) => div().w(w).flex_none().flex().justify_end().text_size(11).text_color(color).child(text);
        return v_flex().id(`c-${s.id}`).px(4).py(4).gap(2)
          .child(h_flex().gap(8).items_center().child(dot).child(name)
            .child(small(48, st?.up && st.ms !== null ? `${st.ms} ms` : "—", st?.ms > SLOW_MS ? t.blocked : t.muted))
            .child(small(44, st?.up && st.uptime !== null ? age(st.uptime) : "—", t.dim)))
          .child(h_flex().pl(16).gap(8).items_center().child(this.linkChip(s, true)).child(div().flex_1()).child(this.sparkline(s)));
      })));
  }

  // Response time over the last BARS probes: one bar each, scaled to the slowest (100 ms floor).
  sparkline(s) {
    const t = theme();
    const h = this.history[s.id] ?? [];
    const peak = Math.max(100, ...h.filter(Number.isFinite));
    const bars = Array.from({ length: BARS }, (_, i) => h[i - (BARS - h.length)]);
    const color = (v) => (v === undefined ? t.raised : v === null ? t.ansi1 : v === "silent" || v > SLOW_MS ? t.blocked : t.accent);
    return h_flex().w(BARS * 3).h(18).gap(1).items_end().flex_none().tooltip("Response time, last 2 minutes")
      .children(bars.map((v) => div().w(2).flex_none().rounded(1).h(Number.isFinite(v) ? 3 + (15 * v) / peak : 2).bg(color(v))));
  }

  render(cx) {
    if (this.compact) return this.compactView();
    const t = theme();
    const tab = (id, label) => {
      const on = this.section === id;
      return div().id(`section-${id}`).h(28).px(12).flex().items_center().rounded(6).text_size(12.5).cursor_pointer()
        .bg(on ? t.selected : t.surface).text_color(on ? t.foreground : t.muted).hover((x) => x.bg(t.hover))
        .role("tab").accessibility_label(label)
        .on_click((_e, cx) => { this.section = id; localStorage.setItem("section", id); cx.notify(); })
        .child(label);
    };
    return v_flex().size_full().bg(t.surface)
      .child(h_flex().h(46).px(14).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(14).text_color(t.foreground).mr(12).child("Developer tools"))
        .child(tab("servers", "Servers"))
        .child(tab("side", "Side panel"))
        .child(tab("proofs", pendingProofs(this) ? `Proofs (${pendingProofs(this)})` : "Proofs"))
        .child(div().flex_1())
        .when(Boolean(props()?.overlay), (el) => el.child(div().id("close").size(26).flex().items_center().justify_center().rounded(6)
          .text_color(t.dim).cursor_pointer().tooltip("Close (Esc)").hover((x) => x.bg(t.hover).text_color(t.foreground))
          .role("button").accessibility_label("Close Developer tools")
          .on_click(() => closeOverlay(props().overlay))
          .child(svg(ICON("x")).size(14)))))
      .child(this.section === "side" ? this.sidePanelSection() : this.section === "proofs" ? proofsSection(this, cx) : this.serversSection());
  }
}
