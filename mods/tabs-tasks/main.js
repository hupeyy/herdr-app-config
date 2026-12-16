import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, terminals, run, openOverlay, theme, window, shared, setShared, layout, settings, knownAgents, exec, home, appHome, watchFolder, checking, readTextFile } from "herdr";
import { openDecisions, waitingReviews, countBy, countFor, rootOf } from "./scope.js";

// Counts of what waits on Alex are kept per workspace (scope.js); the buttons show the one on screen.
// The Tasks mod's integration switches (mods/tasks/integrations.js keeps the same defaults): the
// workspace's own when it has them, else the global ones.
const sources = () => {
  const root = (shared("roots") ?? []).find((r) => r.id === shared("root.active"));
  return { github: true, jira: false, linear: true, ...((root?.integrations ? root.integrations : shared("tasks.integrations")) ?? {}) };
};
const REVIEW_QUEUES = [["reviews", "reviews/reviews.jsonl"], ["proofs", "proofs/proofs.jsonl"]];
const REVIEW_NAMES = { reviews: ["PR review", "PR reviews"], proofs: ["proof", "proofs"], tickets: ["ticket draft", "ticket drafts"] };

// Ticket drafts waiting on Alex: drafts to review now, and follow-ups whose trigger is met.
// `hx ticket due` owns the trigger rule (it asks GitHub whether PRs merged), so ask hx, not copy it.
async function waitingTickets() {
  const hx = (args) => exec("node", [`${appHome()}/hx/hx.mjs`, "ticket", ...args, "--json"], { timeout: 60000 })
    .then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim() || `hx ticket ${args[0]} failed`); return JSON.parse(r.stdout); });
  const [drafts, due] = await Promise.all([hx(["list"]), hx(["due"])]);
  const byId = new Map(drafts.map((r) => [r.id, r]));
  const item = (r, due) => ({ id: r.id, title: r.title, asker: r.asker?.name ?? null, root: rootOf(r.asker), at: r.created_at ?? null, due });
  return [...drafts.filter((r) => r.status === "pending" && !r.trigger).map((r) => item(r, null)),
    ...due.map((d) => item({ ...byId.get(d.id), id: d.id, title: d.title }, d.due))]
    .sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
}
const TICKETS_EVERY_MS = 10 * 60 * 1000;

// Claude started from a shell reports itself (OSC 7501) only while it works. Idle, its pane shows
// the shell or its version ("2.1.337", the claude symlink target). The herdr-resume hook labels
// the terminal claude.session from start to exit.
const CLAUDE = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, tile: null, color: null, shell: false, agent: true };
function withClaude(list) {
  const marked = new Set(terminals().filter((x) => x.labels?.["claude.session"]).map((x) => x.address));
  return list.map((p) => (!p.program?.agent && marked.has(p.terminal) ? { ...p, program: CLAUDE } : p));
}

const JIRA_BLUE = "#2684FF";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    // The + opens space-panel's "Add to this dev workspace" menu, sized by the installed agents.
    this.agentCount = 0;
    cx.spawn(async (cx) => {
      try { this.agentCount = (await knownAgents()).filter((a) => a.installed).length; } catch {}
      cx.notify();
    });
    // Waiting learn-swe questions for the Learn button; the learn pane also sets this when shown.
    if (!checking()) cx.spawn(async (cx) => {
      const learn = `${home()}/.claude/learning`;
      for (;;) {
        const r = await exec("node", [`${learn}/learn.mjs`, "count"]).catch(() => null);
        if (r?.code === 0) setShared("learn.open", Number(r.stdout.trim()) || 0);
        // A rejected watch (no inbox folder) would spin; stop instead.
        if ((await watchFolder(`${learn}/inbox`).catch(() => null)) === null) return;
      }
    });
    // Open decisions (hx decide) for the Decisions button; the decisions pane also sets this when shown.
    if (!checking()) cx.spawn(async (cx) => {
      const dir = `${home()}/.claude/decisions`;
      await exec("node", ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", dir]).catch(() => null);
      for (;;) {
        const text = await readTextFile(`${dir}/decisions.jsonl`).catch(() => null);
        setShared("decisions.openByRoot", openDecisions(text));
        if ((await watchFolder(dir).catch(() => null)) === null) return;
      }
    });
    // PR reviews and proofs waiting on Alex, by kind, for the Review button; the review pane also sets this when shown.
    if (!checking()) for (const [key, file] of REVIEW_QUEUES) cx.spawn(async (cx) => {
      const path = `${home()}/.claude/${file}`, dir = path.replace(/\/[^/]*$/, "");
      for (;;) {
        const text = await readTextFile(path).catch(() => null);
        setShared("review.openByRoot", { ...(shared("review.openByRoot") ?? {}), [key]: waitingReviews(text) });
        if ((await watchFolder(dir).catch(() => null)) === null) return;
      }
    });
    // Ticket drafts: again on every store change, and every 10 minutes while shown, since a PR merge is not a file change.
    if (!checking()) {
      const refresh = (cx) => {
        this.ticketsAgain = this.ticketsBusy;
        if (this.ticketsBusy) return;
        this.ticketsBusy = true;
        cx.spawn(async () => {
          do {
            this.ticketsAgain = false;
            try {
              const items = await waitingTickets();
              setShared("review.tickets", items);
              setShared("review.openByRoot", { ...(shared("review.openByRoot") ?? {}), tickets: countBy(items.map((i) => i.root)) });
            } catch (e) { console.log(`review tickets: ${e}`); }
          } while (this.ticketsAgain);
          this.ticketsBusy = false;
        });
      };
      cx.spawn(async (cx) => {
        for (;;) {
          refresh(cx);
          if ((await watchFolder(`${home()}/.claude/tickets`).catch(() => null)) === null) return;
        }
      });
      cx.timer.every(TICKETS_EVERY_MS, (cx) => { if (window()?.visible) refresh(cx); });
    }
  }

  render() {
    const t = theme();
    const ws = shared("root.active");
    const on = sources();
    const byRoot = shared("review.openByRoot") ?? {};
    const byKind = Object.fromEntries(Object.keys(REVIEW_NAMES).map((k) => [k, countFor(byRoot[k], ws)]));
    const decisionsOpen = countFor(shared("decisions.openByRoot"), ws);
    const sum = Object.values(byKind).reduce((a, n) => a + (Number(n) || 0), 0);
    const split = Object.entries(REVIEW_NAMES).map(([k, [one, many]]) => `${byKind[k] ?? 0} ${(byKind[k] ?? 0) === 1 ? one : many}`).join(", ");
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const inTab = withClaude(panes().filter(p => p.tab === c.id));
      const program = inTab.find(p => p.program?.agent)?.program ?? inTab[0]?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).when(!shared("ui.calm"), (el) => el.spin(900))))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // Jira and GitHub (both mods/tasks rails) always ride along with Files when the welcome picked it.
    const enabled = [...(shared("workspace.panels") ?? ["files"]).filter((id) => id === "files"), "jira", "github", "learn", "decisions"];
    const panelButton = (id, label, icon, color) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14).when(Boolean(color), (el) => el.text_color(color))).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      // The + follows the last tab; once the tabs fill the bar they scroll and it stays at the right.
      .child(h_flex().id("tab-scroll").flex_initial().min_w(0).h_full().items_center().gap(3).overflow_x_scroll().children(shown.map(item)))
      .child(button("tab-new", "+", () => space && openOverlay({
        mod: "space-panel", kind: "popup", width: 240, height: 44 + 30 * (this.agentCount + 4),
        props: { addMenu: { space: space.id, active: true, folder: panes().find((p) => shown.some((c) => c.id === p.tab) && p.cwd)?.cwd ?? space.folder } },
      })))
      .child(div().flex_1())
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(on.jira, el => el.child(panelButton("jira", "Jira", "mods/file-icons/brand/jira.svg", JIRA_BLUE)))
      .when(on.github, el => el.child(panelButton("github", "GitHub", "mods/file-icons/brand/github.svg")))
      .child(panelButton("learn", "Learn", "mods/learn/learn.svg")
        .when((shared("learn.open") ?? 0) > 0, (el) => el.child(div().px(5).h(16).flex().items_center().rounded(8)
          .bg(t.accent).text_color(t.accent_foreground).text_size(10.5).child(String(shared("learn.open"))))))
      .child(panelButton("decisions", "Decisions", "mods/decisions/decisions.svg")
        .when(decisionsOpen > 0, (el) => el.child(div().px(5).h(16).flex().items_center().rounded(8)
          .bg(t.accent).text_color(t.accent_foreground).text_size(10.5).child(String(decisionsOpen)))))
      .child(panelButton("review", "Review", "mods/review/review.svg").tooltip(`Waiting on you: ${split}`)
        .when(sum > 0, (el) => el.child(div().px(5).h(16).flex().items_center().rounded(8)
          .bg(t.accent).text_color(t.accent_foreground).text_size(10.5).child(String(sum)))));
  }
}
