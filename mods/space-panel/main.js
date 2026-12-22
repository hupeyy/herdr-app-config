// The selected root workspace's dev workspaces as Orca-style cards. A dev workspace is a herdr
// space: its tabs (agents, terminals, files) are its children. Expanded, a card shows every tab
// with sub-agents nested; collapsed, it shows the title, folder and the latest agent.
// The root grouping comes from space-tabs (shared "roots" / "space.root").

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, HoverCard } from "gpui-base";
import { spaces, agents, terminals, panes, run, theme, shared, setShared, setAgentOrder, knownAgents, props, openOverlay, closeOverlay, exec, home, appHome, readTextFile, writeTextFile, playSound, settings, watchFolder, checking, window } from "herdr";
import { fileIcon, isLight } from "./file-icons/icons.js";
import { NAMES, nameOf, ICON_LAST, iconBox } from "./pokemon-names.js";
import { loadSprite, VERSION as SPRITE_VERSION } from "./pokemon-sprites.js";
import { flowsOf, flowBars } from "./flows.js";
import { ciBars } from "./ci-bars.js";
import { POLL_MS as CI_POLL_MS, queryFor, parseByUrl } from "./ci.js";

// ---- A Pokémon per dev workspace, after mathieucroset/herdr-pokemon-agents (MIT) ----
// Its menu icons (PokeAPI, gen VII, 40x30) are downloaded on first use into the herdr-app home;
// none ship with this mod. A new dev workspace gets a random Pokémon nobody else has, saved so it
// stays; the Edit dialog (space-new) picks another. Saved in shared "space.pokemon" { spaceId: dex }.
const POKEMON = "space.pokemon";
// A Pokémon given to a dev workspace (a new one, or a new pick in the Edit dialog) is shiny one time
// in 100, like a shiny encounter. Saved in shared "space.shiny" { spaceId: true }.
export const SHINY = "space.shiny";
export const SHINY_ODDS = 0.01;
// A sprite's cache key: the dex number, with "s" for its shiny ("25", "25s").
const spriteKey = (n, shiny) => `${n}${shiny ? "s" : ""}`;
const dexOf = (key) => parseInt(key, 10);
const isShinyKey = (key) => String(key).endsWith("s");
const POKEMON_DIR = "data/pokemon-icons";
const SPRITES = "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites";
// Menu icons up to #809, then the 96x96 front sprites (no icons exist past Gen 7).
const iconUrl = (id) => (id <= ICON_LAST ? `${SPRITES}/pokemon/versions/generation-vii/icons/${id}.png` : `${SPRITES}/pokemon/${id}.png`);
const POKEMON_COUNT = NAMES.length;
const POKEMON_READY = "ready-3"; // 2 added the Poké Ball, 3 every Pokémon: older downloads are completed once
const CARD_ART = 96; // the hover card's sprite box (pokemonButton)
// A card's status from its rows: anything working keeps the dev workspace in progress.
const STATUS_RANK = { blocked: 0, working: 1, done: 2, idle: 3 };
const rollupStatus = (statuses) => statuses.filter((s) => s in STATUS_RANK).sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b])[0] ?? null;
// The Edit dialog's Update sprites (space-new) and its progress (loadSprites).
const SPRITE_REFRESH = "sprites.refresh";
const SPRITE_PROGRESS = "sprites.progress";
const SPRITE_LOG = "sprites.log"; // { since, state: "running" | "done" | "failed", at }: that run's log (logSprites)
const SPRITE_LOG_MS = 5 * 60 * 1000; // sprite-update.mjs's time limit; a "running" older than this died
const CLEARED = "space.cleared"; // { spaceId: { tickets: [key], prs: [url] } }: buttons cleared by hand
const SPRITE_RETRY_MS = 5 * 60 * 1000; // after a sprite download failed on the network (loadSprites)
const FALLBACK_SOUND = "sounds/windows-notify.mp3"; // for a Pokémon with no cry (watchCries)
const POKEMON_BATCH = 150; // files per curl call, under herdr's 30 s exec limit

// Saved picks first; a new dev workspace gets a random Pokémon that no other one has.
// The New dev workspace dialog's pick for a space space.new just made (space-tabs saves it too);
// taking it here keeps the card from showing a random one first.
function pendingPick(id, key) {
  const pending = shared("space.pending");
  return pending?.[key] && !pending.before?.includes(id) ? pending[key] : null;
}

function pokemonFor(ids) {
  const saved = shared(POKEMON) ?? {};
  const fresh = {};
  const shiny = {};
  const used = new Set(Object.values(saved));
  for (const id of ids) {
    if (saved[id]) continue;
    const free = NAMES.map((_, i) => i + 1).filter((n) => !used.has(n));
    const n = pendingPick(id, "pokemon") ?? (free.length ? free[Math.floor(Math.random() * free.length)] : Math.floor(Math.random() * POKEMON_COUNT) + 1);
    fresh[id] = n;
    if (Math.random() < SHINY_ODDS) shiny[id] = true;
    used.add(n);
  }
  if (Object.keys(shiny).length) setShared(SHINY, { ...(shared(SHINY) ?? {}), ...shiny });
  if (Object.keys(fresh).length) setShared(POKEMON, { ...saved, ...fresh });
  return { ...saved, ...fresh };
}

async function ensurePokemonIcons() {
  const dir = `${appHome()}/${POKEMON_DIR}`;
  if (await readTextFile(`${dir}/${POKEMON_READY}`).catch(() => null)) return true;
  const files = [];
  for (let id = 1; id <= POKEMON_COUNT; id++) files.push([`${dir}/${id}.png`, iconUrl(id)]);
  for (let i = 0; i < files.length; i += POKEMON_BATCH) {
    const args = ["-sfL", "--retry", "2", "--connect-timeout", "10", "--parallel", "--parallel-max", "16", "--create-dirs"];
    for (const [file, url] of files.slice(i, i + POKEMON_BATCH)) args.push("-o", file, url);
    const r = await exec("curl", args).catch(() => null);
    if (r?.code !== 0) return false;
  }
  await writeTextFile(`${dir}/${POKEMON_READY}`, String(Date.now()), null).catch(() => null);
  return true;
}


// The card's Poké Ball: a pixel sprite that pokeball-anim.ps1 draws from maps (no
// The card's Poké Ball: the classic 12-pixel sprite that pokeball-anim.ps1 draws from maps (no
// downloaded art). Still when idle; popping open on repeat when an agent needs input; while a dev
// workspace works it rocks one way on its base, rocks the other way, then bounces once (squash,
// stretch, a shadow); while an agent's shell runs it turns flat about its centre with circling
// streaks. herdr can only spin an svg, so the script draws the frames once and the card swaps
// them on a timer (see init). Earlier looks are kept in ./archive.
const BALL_TICK_MS = 70;
const BALL_FRAMES = 22;
// herdr caches images by path, so the version is in every frame's name: bump it whenever the
// motion or the ball changes, or the cards keep showing the old frames.
const BALL_VERSION = "23"; // 5-15 earlier looks (see ./archive), 16-19 the classic sprite, 20-23 one per space
// Each dev workspace has its own ball, like its Pokémon: the classic one or a design from
// pokeball-designs.json (space-new's Edit dialog picks it). Frame names carry the design.
// #2 is left out: it is the classic ball again.
const BALLS = ["classic", ...Array.from({ length: 26 }, (_, i) => `d${String(i + 1).padStart(2, "0")}`).filter((d) => d !== "d02")];
const BALL_PICK = "space.balls";
const ballName = (d, frame) => `${POKEMON_DIR}/pokeball-v${BALL_VERSION}-${d}-${frame}.png`;
// While an agent waits: the opening (closed, half open, open), then the open frame holds, on repeat.
const OPEN_FRAMES = 7;
const OPEN_CYCLE = 27; // the 7 opening frames plus 20 ticks (1.4 s) held open
// Cells of the design's sheet (pokeball-anim.ps1): still, the working frames, spin, opening, open.
const STILL_CELL = 0;
const openCell = (i) => 1 + BALL_FRAMES + SPIN_CELLS + i;
const OPEN_CELL = 1 + BALL_FRAMES + 18 + 7;
const ballCell = (tick) => 1 + (tick % BALL_FRAMES);
// An agent with a shell still running: a full turn in 12 frames, then 6 frames of pause.
const SPIN_FRAMES = 18;
const SPIN_CELLS = 18;
const spinCell = (tick) => 1 + BALL_FRAMES + (tick % SPIN_FRAMES);
const SHEET_CELLS = OPEN_CELL + 1;
// One 24x24 cell of the sheet: the sheet sits behind a clipping box, moved left. Swapping one
// file per frame made the ball flash (herdr loads an image when first shown, and drops unshown ones).
const ballCellImage = (d, cell) => div().w(24).h(24).flex_none().relative().overflow_hidden()
  .child(image(ballName(d, "sheet")).absolute().top(0).left(-24 * cell).w(24 * SHEET_CELLS).h(24));

// Draws one design's frames once (about a second); true when they are there.
async function makeBallFrames(d) {
  const dir = `${appHome()}/${POKEMON_DIR}`;
  const ready = `${dir}/pokeball-v${BALL_VERSION}-${d}-ready`;
  if (await readTextFile(ready).catch(() => null)) return true;
  await exec("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", `${appHome()}/mods/space-panel/pokeball-anim.ps1`,
    "-Dir", dir, "-Version", `${BALL_VERSION}-${d}`, ...(d === "classic" ? [] : ["-Design", d])]).catch(() => null);
  return Boolean(await readTextFile(ready).catch(() => null));
}

// Saved picks first; a new dev workspace gets a random ball, one no other has while any is free.
function ballsFor(ids) {
  const saved = shared(BALL_PICK) ?? {};
  const fresh = {};
  const used = new Set(Object.values(saved));
  for (const id of ids) {
    if (BALLS.includes(saved[id])) continue;
    const free = BALLS.filter((d) => !used.has(d));
    const pool = free.length ? free : BALLS;
    fresh[id] = pendingPick(id, "ball") ?? pool[Math.floor(Math.random() * pool.length)];
    used.add(fresh[id]);
  }
  if (Object.keys(fresh).length) setShared(BALL_PICK, { ...saved, ...fresh });
  return { ...saved, ...fresh };
}

// The Jira and GitHub marks (Simple Icons, CC0), as in the Tasks board (mods/tasks/brand.js).
const JIRA = "mods/file-icons/brand/jira.svg";
const GITHUB = "mods/file-icons/brand/github.svg";
const JIRA_BLUE = "#2684FF";
const LINEAR = "mods/tasks/icons/linear.svg";
const LINEAR_INDIGO = "#5E6AD2";
// The Tasks board's source switches (mods/tasks/integrations.js): the workspace's own when it has
// them, else the global ones. An off source has no buttons here.
const sourcesOn = () => {
  const root = (shared("roots") ?? []).find((r) => r.id === shared("root.active"));
  return { github: true, jira: false, linear: true, ...((root?.integrations ? root.integrations : shared("tasks.integrations")) ?? {}) };
};
// The New dev workspace menu: a heading, one row per source that is on, and Custom.
const newMenuHeight = () => 50 + 30 * (1 + Object.values(sourcesOn()).filter(Boolean).length);
// Locked dev workspaces, set from the card menu (menu-spaces): no close, no moving tabs out.
const LOCKED = "space.locked";
// The theme color at a given alpha ("1f" ~ 12%), for tinted backdrops.
const tint = (hex, alpha) => `${String(hex).slice(0, 7)}${alpha}`;
const isLocked = (id) => Boolean((shared(LOCKED) ?? {})[id]);
// Where a tab can move from the menu: the other dev workspaces of its root workspace.
function moveTargets(spaceId) {
  const rootOf = shared("space.root") ?? {};
  return spaces().filter((s) => s.id !== spaceId && rootOf[s.id] === rootOf[spaceId]);
}
// A locked dev workspace cannot be closed, so its only tab cannot leave (that would close it).
function canMove(move) {
  if (!move || !moveTargets(move.space).length) return false;
  return !isLocked(move.space) || (spaces().find((s) => s.id === move.space)?.tabs.length ?? 0) > 1;
}
// A confirmed tab move, posted by the confirm popup (its own instance) to the sidebar.
const MOVE_REQUEST = "space-panel.move";
const DRAG_START_PX = 6;
const COMPACT_PX = 120; // under this drawn width the cards show only the Poké Ball and the Pokémon
const AGENT_POLL_MS = 5000;
// { paneId: agentId } written by each agent-view tab, so a click focuses an open one.
const AGENT_TABS = "agent.tabs";
// { paneId: { path, id, type, description } }: which agent each agent-view tab shows.
const AGENT_VIEW = "agent.view";
// Tickets and PRs the dev workspace's Claude sessions work on (see pollWork).
const WORK = "space.work";
const SORT = "space.sort"; // "number" (default): cards by ticket, issue or PR number; "manual": drag order
// tasks.snapshot is ~200 KB (every board ticket). Reading it on each render pushed the render past
// the script time limit ("This view could not be re-rendered ... interrupted"), so read it at most
// every TASKS_TTL_MS and keep only what the cards look up.
const TASKS_TTL_MS = 30000;
let tasksCache = null;
function tasksIndex() {
  if (tasksCache && Date.now() - tasksCache.read < TASKS_TTL_MS) return tasksCache;
  const snap = shared("tasks.snapshot");
  const tickets = new Map((snap?.tickets ?? []).map((x) => [x.key, { key: x.key, url: x.url, summary: x.summary }]));
  const anyUrl = [...tickets.values()].find((x) => x.url)?.url;
  tasksCache = { read: Date.now(), tickets, jiraBase: anyUrl?.replace(/\/browse\/.*$/, "") ?? null,
    prs: [...(snap?.mine ?? []), ...(snap?.review ?? [])],
    issues: new Map((snap?.linear?.issues ?? []).map((x) => [x.key, { key: x.key, url: x.url }])) };
  return tasksCache;
}
const WORK_POLL_MS = 20000;
const uniqueBy = (list, keyOf) => list.filter((x, i) => x && list.findIndex((y) => y && keyOf(y) === keyOf(x)) === i);

// Every target opens as its own tab in the Tasks board; with none, the board opens on a list.
// `workspace` makes the board close tabs left open for other dev workspaces (pinned ones stay).
function openAll(_cx, targets, fallback, workspace) {
  openTask(targets.length ? { targets, workspace } : { ...fallback, workspace });
}
function setLocked(id, on) {
  const all = { ...(shared(LOCKED) ?? {}) };
  if (on) all[id] = true; else delete all[id];
  setShared(LOCKED, all);
}
// A name from workspace-chrome, "jira" / "github" (a dev workspace's icon choice), or a full path.
const ICON = (name) => (name === "jira" ? JIRA : name === "github" ? GITHUB : name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`);
// Fallbacks only: a mark takes the theme's own ansi color, so it follows the palette.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
// Text on a color fill: dark on light fills (orange, amber), white on deep ones.
const inkOn = (hex) => {
  const n = parseInt(String(hex).slice(1, 7), 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150 ? "#1b1b1b" : "#ffffff";
};

const TICKET_KEY = /(?<![A-Za-z0-9])([A-Z][A-Z0-9]+-\d+)/i;
// RipplePoint's tickets live in Linear (team RPT, was RIP: Linear redirects the old keys); RIPPLE-<n> stays on Jira.
const LINEAR_KEY = /^(RPT|RIP)-\d+$/i;
const linearUrl = (key) => `https://linear.app/ripplepoint/issue/${key.toUpperCase().replace(/^RIP-/, "RPT-")}`;
// The Tasks board's single-board lease and request (see mods/tasks/main.js).
const BOARD_LEASE_MS = 40000;

function ago(ms) {
  if (!ms) return "";
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

const basename = (path) => (path ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const fillOf = (t, color) => (color?.startsWith("#") ? color : (t[color] ?? MARK[color] ?? t.ansi6));

// Opens the Tasks board on a ticket, a PR, or one of its tabs, reusing an open board.
function openTask(target) {
  const open = Date.now() - (shared("tasks.board")?.at ?? 0) < BOARD_LEASE_MS;
  setShared("tasks.request", { target, at: Date.now() });
  if (!open) run("mod.open", { name: "tasks" });
}

// What a child row's right-click menu offers. m: { tab, name, split } for a tab,
// { pane } for one pane of a split tab, { terminal, pane? } for a sub-agent.
function rowActions(m) {
  if (m.tab) return [
    { id: "rename", label: "Rename…", icon: "square-pen" },
    ...(canMove(m.move) ? [{ id: "move", label: "Move to…", icon: "folder" }] : []),
    { id: "close", label: m.split ? "Close tab and its panes" : "Close", icon: "x", run: () => run("tab.close", { id: m.tab }) },
  ];
  if (m.terminal) return [
    ...(m.pane ? [{ id: "hide", label: "Hide pane (keeps running)", icon: "minus", run: () => run("terminal.park", { terminal: m.terminal }) }] : []),
    { id: "kill", label: "End sub-agent", icon: "x", run: () => run("terminal.kill", { terminal: m.terminal }) },
  ];
  return [{ id: "close", label: "Close pane", icon: "x", run: () => run("pane.close", { pane: m.pane }) }];
}

// A file tab's icon: its file's VS Code icon, or the files icon for a folder browser.
function fileProgram(pane, label, light) {
  const file = (shared("file.tabs") ?? {})[pane.pane]?.file ?? (/\.[^.]+$/.test(label ?? "") ? label : null);
  return file ? { icon: fileIcon(file, light), tint: false } : { icon: ICON("files"), tint: true };
}

// Claude started from a shell reports itself (OSC 7501) only while it works. Idle, its pane shows
// the shell or its version ("2.1.337", the claude symlink target). The herdr-resume hook labels
// the terminal claude.session from start to exit.
const CLAUDE = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, tile: null, color: null, shell: false, agent: true };
function withClaude(list, all) {
  const marked = new Set(all.filter((x) => x.labels?.["claude.session"]).map((x) => x.address));
  return list.map((p) => (!p.program?.agent && marked.has(p.terminal) ? { ...p, program: CLAUDE } : p));
}

function programIcon(p, color) {
  if (!p?.icon) return svg(ICON("terminal")).size(14).flex_none().text_color(color);
  return p.tint ? svg(p.icon).size(14).flex_none().text_color(color) : image(p.icon).w(14).h(14).flex_none();
}

// Shells an agent started that are still running after its turn ended (a background command, a
// dev server): herdr then reports done or idle, but work is still going on. Found by process tree
// under each agent's terminal. Left out: the agent's own children from its first minute (MCP
// servers), the status-line script, and anything younger than 3 s (hooks, quick commands).
const SHELLS = new Set(["bash.exe", "sh.exe", "cmd.exe", "powershell.exe", "pwsh.exe"]);
// Each scan starts a PowerShell, which takes seconds on a busy laptop, so it runs rarely.
const SHELL_POLL_MS = 15000;
// Lists only shells and the terminals' direct children (the agents); every process with its
// command line takes seconds.
const psTree = (pids) => "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $now = Get-Date; "
  + `$f = "Name='bash.exe' OR Name='sh.exe' OR Name='cmd.exe' OR Name='powershell.exe' OR Name='pwsh.exe' OR ${pids.map((p) => `ParentProcessId=${Number(p)}`).join(" OR ")}"; `
  + "@(Get-CimInstance Win32_Process -Filter $f -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ForEach-Object { "
  + "@{ id = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; age = [int](($now - $_.CreationDate).TotalSeconds); cmd = [string]$_.CommandLine } }) | ConvertTo-Json -Compress";

async function agentShells(roots) {
  const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", psTree(roots.map((x) => x.pid))]).catch(() => null);
  if (r?.code !== 0) return null;
  const procs = JSON.parse(r.stdout || "[]");
  const kids = new Map();
  for (const p of procs) kids.set(p.parent, [...(kids.get(p.parent) ?? []), p]);
  const found = new Map();
  for (const { address, pid } of roots) {
    // depth 1 is the agent program under the terminal's shell; its shells sit below it.
    for (const agent of kids.get(pid) ?? []) {
      const stack = [...(kids.get(agent.id) ?? [])];
      const shells = [];
      while (stack.length) {
        const p = stack.pop();
        const name = p.name.toLowerCase();
        if (SHELLS.has(name) && p.age >= 3 && agent.age - p.age >= 60 && !/statusline/i.test(p.cmd)) { shells.push(p); continue; }
        stack.push(...(kids.get(p.id) ?? []));
      }
      if (shells.length) {
        const newest = shells.sort((a, b) => a.age - b.age)[0];
        found.set(address, { count: shells.length, cmd: newest.cmd.replace(/\s+/g, " ").slice(0, 160) });
      }
    }
  }
  return found;
}

function statusIcon(t, status, shell) {
  if (!status) return div().w(12).flex_none();
  if (shell && status !== "working" && status !== "blocked" && status !== "error") return svg(ICON("terminal")).size(12).flex_none().text_color(t.working);
  if (status === "working") return svg(ICON("spinner")).size(12).flex_none().text_color(t.working).when(!shared("ui.calm"), (el) => el.spin(900));
  if (status === "blocked" || status === "error") return div().w(12).flex_none().text_size(11).text_color(t.blocked).child("●");
  if (status === "done") return svg(ICON("circle-check")).size(12).flex_none().text_color(t.done);
  return svg(ICON("circle-check")).size(12).flex_none().text_color(t.dim);
}

// Each card's Poké Ball is its own retained view, so an animation tick redraws only the balls that
// changed. A tick that redrew the whole sidebar (14 a second while anything worked) cost ~18% CPU.
const PANELS = new Map(); // key -> the sidebar that owns the balls
class BallView extends View {
  init(props) { this.key = props?.key; this.space = props?.space; }
  render() { return PANELS.get(this.key)?.markView(this.space) ?? div(); }
}

export default class DevWorkspaces extends View {
  init(_props, cx) {
    this.expanded = new Map(); // spaceId -> true/false, set by the card's chevron
    this.agentChoices = [];
    this.dropTarget = null; // the card under the pointer during a card drag
    // A press arms a card drag; it starts only once the pointer moves. Selecting a dev workspace
    // reflows the cards, so a plain click could otherwise release on another card and move.
    this.press = null; // { x, y } of the press
    this.moved = false;
    this.lastMove = Number(shared(MOVE_REQUEST)?.at ?? 0);
    this.pending = []; // after a move: [{ terminal, name, at }] to rename, [{ tab, at }] to close
    if (props()?.moveConfirm) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    // The Clear popup only draws its menu: none of the panel's polling, watching or animation.
    if (props()?.clearMenu) return;
    const menu = props()?.rowMenu;
    if (menu) {
      this.renaming = false;
      this.handle = cx.focus_handle();
      this.newName = InputState.new({ value: menu.name ?? "", placeholder: "Empty: called by its number" });
      this.newName.on("submit", () => this.rename());
      return;
    }
    cx.spawn(async (cx) => {
      try { this.agentChoices = (await knownAgents()).filter((a) => a.installed); } catch {}
      cx.notify();
    });
    // Repaints the "3h" times; live data re-renders by itself.
    cx.timer.every(30000, (cx) => cx.notify());
    // Steps a tab move along (see settle) without waiting for the next live update.
    cx.timer.every(200, (cx) => { if (this.pending.length) cx.notify(); });
    this.shells = new Map(); // terminal address -> { count, cmd }
    cx.timer.every(SHELL_POLL_MS, (cx) => this.pollShells(cx));
    // /flow's state files: read on every change in the folder, and every minute as a backstop.
    this.flows = [];
    const flowDir = `${home()}/.claude/flow`;
    const readFlows = async (cx) => {
      // Each space's Claude sessions, so flows.mjs can drop a flow its agent left with /clear.
      const byAddress = new Map(terminals().map((x) => [x.address, x]));
      const sessions = agents().map((a) => [a.space, byAddress.get(a.address)?.labels?.["claude.session"]]).filter(([sp, sid]) => sp && sid).map(([sp, sid]) => `${sp}=${sid}`);
      const r = await exec("node", [`${appHome()}/mods/space-panel/flows.mjs`, flowDir, ...sessions]).catch(() => null);
      try { this.flows = JSON.parse(r?.stdout || "[]"); cx.notify(); } catch {}
    };
    cx.spawn(async (cx) => { await readFlows(cx); for (;;) { const got = await watchFolder(flowDir); if (!got.length) return; await readFlows(cx); } });
    cx.timer.every(60000, (cx) => { readFlows(cx); });
    this.pokemonReady = false;
    cx.spawn(async (cx) => { this.pokemonReady = await ensurePokemonIcons(); cx.notify(); });
    this.ballsReady = new Set(); // designs whose frames are drawn
    this.sprites = new Map(); // spriteKey ("25", "25s") -> pokemon-sprites.js's { path, w, h, source }, "pending" or null
    // Steps the Poké Ball animations; redraws only while some dev workspace is working or has a
    // shell running. One tick serves both cycles (22 and 18 frames).
    this.ballTick = 0;
    this.anyWorking = false;
    this.openedAt = new Map(); // waiting space id -> the tick its first opening started
    this.anyWaiting = false;
    this.panelKey = `panel-${Date.now()}-${Math.random()}`;
    PANELS.set(this.panelKey, this);
    this.marks = new Map(); // space id -> what its ball shows (card() records it each render)
    this.ballViews = new Map(); // space id -> its BallView entity
    this.drawnMark = new Map(); // space id -> the frame its BallView last drew
    cx.timer.every(BALL_TICK_MS, (cx) => {
      const animate = (this.anyWorking || this.anyWaiting || this.shells.size) && this.ballsReady.size && !shared("ui.calm");
      if (animate) this.ballTick += 1; // never wraps, so an opening's frame is ballTick minus its start
      let attach = false;
      for (const id of this.marks.keys()) {
        if (!this.ballViews.has(id)) { this.ballViews.set(id, cx.new(BallView, { key: this.panelKey, space: id })); attach = true; continue; }
        const frame = this.markKey(id);
        if (frame !== this.drawnMark.get(id)) cx.notify(this.ballViews.get(id));
      }
      for (const [id, view] of this.ballViews) if (!this.marks.has(id)) { view.release(); this.ballViews.delete(id); this.drawnMark.delete(id); }
      if (attach) cx.notify(); // the sidebar picks up the new ball views
    });
    cx.timer.every(WORK_POLL_MS, (cx) => this.pollWork(cx));
    this.pollWork(cx);
    this.ci = {}; // PR url -> its CI (ci.js), for the open PRs the cards name
    this.ciWant = new Map(); // PR url -> when a card last named it
    this.ciAsked = new Set();
    this.ciAt = 0;
    cx.timer.every(10000, (cx) => this.pollCi(cx));
    this.subagents = new Map(); // claude session id -> its subagents (scan-agents.mjs)
    cx.timer.every(AGENT_POLL_MS, (cx) => this.pollAgents(cx));
    this.pollAgents(cx);
    this.cries = new Map(); // dex -> its cry's path (cries.mjs), or null when it has none
    this.spaceStatus = new Map(); // space id -> the card's rolled-up status (rollupStatus)
    this.agentStatus = new Map(agents().map((a) => [a.address, a.status]));
    cx.timer.every(1000, () => this.watchCries());
  }

  // The space's Pokémon cries when one of its agents finishes unseen ("done") or needs you
  // ("blocked"), the moments Herdr notifies. settings.json points Herdr's own sounds at
  // sounds/silent.mp3, so only the cry plays; a Pokémon without one plays the old sound.
  // Only the sidebar copy plays: the menu popups are copies of this mod too.
  watchCries() {
    const p = props() ?? {};
    if (p.addMenu || p.newMenu || p.rowMenu || p.moveConfirm) return;
    const now = agents();
    const space = now.find((a) => {
      const before = this.agentStatus.get(a.address);
      return before !== undefined && before !== a.status && (a.status === "done" || a.status === "blocked");
    })?.space;
    this.agentStatus = new Map(now.map((a) => [a.address, a.status]));
    // Settings > Alerts > Play sounds off silences the cries too; a click on a Pokémon still cries.
    if (!space || settings().sounds?.enabled === false) return;
    playSound(this.cries.get(this.pokemon?.[space]) ?? FALLBACK_SOUND); // one cry per tick
  }

  // Fetches the cries of the Pokémon on cards (cries.mjs), a batch at a time.
  loadCries(cx) {
    const missing = [...new Set(Object.values(this.pokemon ?? {}))].filter((d) => !this.cries.has(d));
    if (this.loadingCries || !missing.length) return;
    this.loadingCries = true;
    cx.spawn(async () => {
      try {
        const res = await exec("node", [`${home()}/.config/herdr-app/mods/space-panel/cries.mjs`, ...missing.map(String)]);
        for (const [d, path] of Object.entries(JSON.parse(res.stdout || "{}"))) this.cries.set(Number(d), path);
      } catch {} finally { this.loadingCries = false; }
    });
  }

  // Only agents that are not working can be hiding a running shell, so skip the scan when none is.
  pollShells(cx) {
    if (this.polling) return;
    const roots = terminals().filter((x) => x.state === "live" && x.pid && (x.status?.state ?? x.status) !== "working")
      .filter((x) => x.status?.app || x.reported).map((x) => ({ address: x.address, pid: x.pid }));
    if (!roots.length) { if (this.shells.size) { this.shells = new Map(); cx.notify(); } return; }
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const found = await agentShells(roots);
        if (found && JSON.stringify([...found]) !== JSON.stringify([...this.shells])) { this.shells = found; cx.notify(); }
      } finally { this.polling = false; }
    });
  }

  // tint: the icon's own colour when enabled (the Jira mark's blue); a disabled one stays dim.
  iconButton(t, id, iconName, tip, onClick, enabled = true, tint = null, count = 0) {
    return h_flex().id(id).p(3).gap(2).items_center().rounded(5).flex_none().text_color(enabled ? tint ?? t.foreground : t.dim).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(tint ?? t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(cx, e); })
      .child(svg(ICON(iconName)).size(13))
      .when(count > 1, (el) => el.child(div().text_size(10).font_semibold().text_color(t.muted).child(String(count))));
  }

  // Subagents run inside their Claude process, so herdr has no terminal for them; Claude Code's
  // transcripts beside each session say which run and what they do (scan-agents.mjs).
  pollAgents(cx) {
    if (this.agentScan) return;
    const sessions = [...new Set(terminals().map((x) => x.labels?.["claude.session"]).filter(Boolean))];
    if (!sessions.length) { if (this.subagents.size) { this.subagents = new Map(); cx.notify(); } return; }
    this.agentScan = true;
    cx.spawn(async (cx) => {
      try {
        const res = await exec("node", [`${home()}/.config/herdr-app/mods/space-panel/scan-agents.mjs`, ...sessions]);
        const next = new Map(Object.entries(JSON.parse(res.stdout || "{}")).filter(([, list]) => list.length));
        if (JSON.stringify([...next]) !== JSON.stringify([...this.subagents])) { this.subagents = next; cx.notify(); }
      } catch {} finally { this.agentScan = false; }
    });
  }

  // A subagent shows in its dev workspace's one agent tab (mod agent-view): the tab is reused and
  // pointed at this agent (shared "agent.view"), and made only when the workspace has none.
  openAgent(space, a, viewer) {
    const target = { path: a.path, id: a.id, type: a.type, description: a.description };
    const name = (a.description || a.type).slice(0, 40);
    run("space.select", { id: space.id });
    if (!viewer) { run("tab.new", { space: space.id, mod: "agent-view", name, props: target }); return; }
    setShared(AGENT_VIEW, { ...(shared(AGENT_VIEW) ?? {}), [viewer.pane]: target });
    run("tab.rename", { id: viewer.tab, name });
    run("tab.select", { id: viewer.tab });
    run("pane.focus", { pane: viewer.pane });
  }

  // Each live Claude session's tickets and PRs (scan-work.mjs reads its transcript), filed under
  // the dev workspace its pane is in, in shared "space.work". A session that exited keeps its finds
  // there until that dev workspace closes; a /clear (a new session in the same terminal) drops them.
  // CI for the PRs the cards show: once a minute while the window shows, and soon after a card
  // names a PR not asked about yet. Read-only; one GraphQL query for all of them.
  pollCi(cx) {
    if (checking() || this.ciLoading) return;
    const now = Date.now();
    for (const [url, at] of this.ciWant) if (now - at > 120000) this.ciWant.delete(url);
    const urls = [...this.ciWant.keys()];
    const query = queryFor(urls);
    if (!query) return;
    const due = now - this.ciAt >= CI_POLL_MS && window()?.visible;
    if (!due && urls.every((u) => this.ciAsked.has(u))) return;
    this.ciLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 30000 });
        const json = JSON.parse(r.stdout || "{}");
        if (json.data) { this.ci = parseByUrl(json); this.ciAsked = new Set(urls); }
      } catch {}
      this.ciAt = Date.now();
      this.ciLoading = false;
      cx.notify();
    });
  }

  pollWork(cx) {
    if (this.scanning) return;
    const tabSpace = new Map(spaces().flatMap((s) => s.tabs.map((tab) => [tab.id, s.id])));
    const paneOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const live = new Map(); // session -> { space, terminal }
    for (const x of terminals()) {
      const sid = x.labels?.["claude.session"];
      const space = tabSpace.get(paneOf.get(x.address)?.tab);
      if (sid && space) live.set(sid, { space, terminal: x.address });
    }
    if (!live.size) return;
    this.scanning = true;
    cx.spawn(async (cx) => {
      try {
        const res = await exec("node", [`${home()}/.config/herdr-app/mods/space-panel/scan-work.mjs`, ...live.keys()]);
        const found = JSON.parse(res.stdout || "{}");
        const known = new Set(spaces().map((s) => s.id));
        const liveTerminals = new Set([...live.values()].map((l) => l.terminal));
        // Kept: sessions still live, and exited ones whose terminal now runs no other session.
        // Entries saved before `terminal` was recorded are from sessions no longer live, so they go.
        const sessions = Object.fromEntries(Object.entries(shared(WORK)?.sessions ?? {}).filter(([sid, w]) =>
          known.has(w.space) && (live.has(sid) || (w.terminal && !liveTerminals.has(w.terminal)))));
        for (const [sid, { space, terminal }] of live) {
          sessions[sid] = { space, terminal, tickets: found[sid]?.tickets ?? [], prs: found[sid]?.prs ?? [], worktrees: found[sid]?.worktrees ?? [] };
        }
        const next = { sessions };
        if (JSON.stringify(next) !== JSON.stringify(shared(WORK) ?? {})) { setShared(WORK, next); cx.notify(); }
      } catch {} finally { this.scanning = false; }
    });
  }

  // One child row: status, program icon, bold name, " - latest message" dim, age on the right.
  row(t, r) {
    return h_flex().id(r.id).pl(6 + r.depth * 16).pr(6).h(26).flex_none().gap(6).items_center().rounded(6)
      .cursor_pointer().when(r.focused, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); r.onClick(cx); })
      // Tabs move only through Move to…: a press on a row never starts a card drag either.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(Boolean(r.menu), (el) => el.on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        // Tall enough for the Move to… list too, which replaces the actions in the same popup.
        const lines = Math.max(rowActions(r.menu).length, r.menu.move ? Math.min(8, moveTargets(r.menu.move.space).length + 1) : 0);
        openOverlay({ mod: "space-panel", kind: "popup", width: 230, height: 44 + 30 * lines, props: { rowMenu: r.menu } });
      }))
      .when(r.depth > 0, (el) => el.child(div().w(8).h(12).mt(-6).flex_none().border_l(1.5).border_b(1.5).rounded_bl(5).border_color(t.input)))
      .when(Boolean(r.shell), (el) => el.tooltip(`Running ${r.shell.count > 1 ? `${r.shell.count} shells` : "a shell"}: ${r.shell.cmd}`))
      .child(statusIcon(t, r.status, r.shell))
      .child(programIcon(r.program, t.foreground))
      .child(h_flex().flex_1().min_w(0).gap(4).items_center().text_size(12.5)
        .child(div().flex_none().max_w(140).truncate().font_semibold().text_color(t.foreground).child(r.name))
        .when(Boolean(r.msg), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`- ${r.msg}`))))
      .when(Boolean(r.mark), (el) => el.child(div().flex_none().text_size(11).font_semibold()
        .text_color(r.mark === "M" ? t.ansi3 : r.mark === "A" ? t.ansi2 : t.ansi1).tooltip("Git status").child(r.mark)))
      .when(Boolean(r.at), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(r.at))));
  }

  // A space's tabs as child rows, in tab order. A one-pane tab is one row; a tab with splits lists
  // its panes; agents' live sub-agents (terminals they started with `hc run`) nest under them.
  childRows(space, ctx) {
    const { allPanes, all, byAddress } = ctx;
    // The agent viewer tab is not a child of its own: the subagent's row stands for it.
    const mine = allPanes.filter((p) => p.mod !== "agent-view" && space.tabs.some((x) => x.id === p.tab));
    const viewer = allPanes.find((p) => p.mod === "agent-view" && space.tabs.some((x) => x.id === p.tab));
    const showing = viewer ? (shared(AGENT_TABS) ?? {})[viewer.pane] : null;
    const viewerOn = Boolean(viewer && space.active && space.tabs.find((x) => x.id === viewer.tab)?.active);
    // A Claude that stopped on a question (the Reader's "reader.asks" label) waits on Alex too.
    const statusOf = (raw, fallback) => {
      const s = (typeof raw?.status === "string" ? raw.status : raw?.status?.state) ?? fallback ?? "idle";
      return s !== "working" && raw?.labels?.["reader.asks"] ? "blocked" : s;
    };
    const msgOf = (raw) => raw?.report?.msg ?? raw?.status?.msg ?? "";
    const go = (pane) => () => { run("space.select", { id: space.id }); run("tab.select", { id: pane.tab }); run("pane.focus", { pane: pane.pane }); };
    const paneName = (pane) => {
      if (!pane.terminal) return pane.title || pane.mod || "Panel";
      const raw = byAddress.get(pane.terminal);
      return (pane.program?.agent ? raw?.title : null) || pane.program?.name || pane.title || pane.terminal;
    };
    const rows = [];
    const addKids = (address, depth) => {
      // The session's own subagents (Claude's Agent tool, inside its process; see pollAgents).
      const session = byAddress.get(address)?.labels?.["claude.session"];
      for (const a of (session && this.subagents.get(session)) || []) {
        rows.push({
          id: `agent-${a.id}`, depth, status: a.running ? "working" : "done", program: CLAUDE,
          name: a.description || a.type, msg: a.running ? a.activity : `${a.type}, finished`, at: a.at,
          focused: viewerOn && showing === a.id, onClick: () => this.openAgent(space, a, viewer),
        });
      }
      for (const k of all.filter((x) => x.parent === address && x.state === "live")) {
        const pane = mine.find((p) => p.terminal === k.address);
        rows.push({
          id: `sub-${k.address}`, depth, status: statusOf(k), program: k.program,
          name: k.title || k.name || k.program?.name || k.address, msg: msgOf(k), at: k.status_ms, focused: Boolean(pane?.focused),
          menu: { terminal: k.address, pane: pane?.pane ?? null }, shell: this.shells.get(k.address),
          // A sub-agent has no pane: give it one beside the main pane, or focus the one it has.
          onClick: pane ? go(pane) : () => { run("space.select", { id: space.id }); run("terminal.keep", { terminal: k.address, place: "right" }); },
        });
        addKids(k.address, depth + 1);
      }
    };
    const paneRow = (pane, depth, label, tabActive, menu) => {
      const raw = pane.terminal ? byAddress.get(pane.terminal) : null;
      const agent = Boolean(pane.program?.agent);
      return {
        id: `pane-${pane.pane}`, depth, status: agent ? statusOf(raw, pane.status) : null,
        program: pane.mod === "file-view" ? fileProgram(pane, label, ctx.light) : pane.mod === "agent-view" ? CLAUDE : pane.program,
        name: label, msg: agent ? msgOf(raw) : basename(pane.cwd ?? ""), at: agent ? raw?.status_ms : null,
        shell: pane.terminal ? this.shells.get(pane.terminal) : null,
        mark: pane.mod === "file-view" ? (shared("file.tabs") ?? {})[pane.pane]?.mark ?? null : null,
        focused: space.active && tabActive && pane.focused, onClick: go(pane), menu,
      };
    };
    for (const tab of space.tabs) {
      // A Claude pane's Reader is the same chat shown another way: one row, not a second pane.
      // The row opens whichever of the two fills the tab (the zoomed one), else the Reader.
      const reader = mine.find((p) => p.tab === tab.id && p.mod === "reader");
      const inTab = mine.filter((p) => p.tab === tab.id && p.mod !== "reader");
      const lead = inTab.find((p) => p.program?.agent) ?? inTab.find((p) => p.focused) ?? inTab[0];
      if (!lead) continue;
      // An unnamed tab is called by its number; the lead pane's name says more.
      const label = tab.named ? tab.name : paneName(lead);
      const move = { tab: tab.id, space: space.id, name: tab.named ? tab.name : null, label };
      const tabMenu = { tab: tab.id, name: tab.named ? tab.name : "", label, split: inTab.length > 1, move };
      if (inTab.length === 1) {
        rows.push(paneRow(lead, 0, label, tab.active, tabMenu));
        if (reader) {
          const shown = lead.zoomed ? lead : reader;
          Object.assign(rows[rows.length - 1], { onClick: go(shown), focused: space.active && tab.active && (lead.focused || reader.focused) });
        }
        if (lead.terminal) addKids(lead.terminal, 1);
        continue;
      }
      rows.push({ id: `tab-${tab.id}`, depth: 0, status: tab.status, program: { icon: ICON("panel-right"), tint: true },
        name: label, msg: `${inTab.length} panes`, focused: false, menu: tabMenu,
        onClick: () => { run("space.select", { id: space.id }); run("tab.select", { id: tab.id }); } });
      for (const pane of inTab) {
        rows.push(paneRow(pane, 1, paneName(pane), tab.active, { pane: pane.pane }));
        if (pane.terminal) addKids(pane.terminal, 2);
      }
    }
    return { rows, mine };
  }

  // Which frame a space's ball shows now: BallView redraws only when this changes.
  markKey(id) {
    const m = this.marks.get(id);
    if (!m) return "";
    const opening = (this.ballTick - (this.openedAt.get(id) ?? this.ballTick)) % OPEN_CYCLE;
    if (m.status === "blocked") return m.drawn ? `b${opening < OPEN_FRAMES ? opening : "o"}` : "bdot";
    if (m.status === "working") return m.drawn ? `w${this.ballTick % 1000}` : "wspin";
    if (m.shell) return m.drawn ? `s${this.ballTick % 1000}` : "sterm";
    return m.drawn ? `still-${m.d}` : `tile-${m.fill}-${m.icon ?? ""}`;
  }

  // The space's own mark, like Orca's dot: the Poké Ball open when an agent needs input (a red
  // dot until the art is ready); rocking and hopping while one works (a spinner until then);
  // spinning with a pause while an agent's shell runs (a terminal icon until then); else
  // standing still (the color tile until then). Frames are 18x24 (ball, room, a shadow), spin
  // frames 24x24 for their streaks; all sit in 24x24 cells of one sheet. The slot is 20 wide (a
  // spin's streaks overhang it), so titles stay put.
  // Frames show at their own size: scaled, nearest-neighbour pixels blur.
  markView(id) {
    const m = this.marks.get(id);
    if (!m) return div();
    this.drawnMark.set(id, this.markKey(id));
    const t = theme();
    const { status, drawn, d, shell, fill, icon } = m;
    const ball = (cell) => div().w(20).h(24).flex_none().flex().items_end().justify_center().child(ballCellImage(d, cell));
    const opening = (this.ballTick - (this.openedAt.get(id) ?? this.ballTick)) % OPEN_CYCLE;
    return status === "blocked" && drawn
      ? ball(opening < OPEN_FRAMES ? openCell(opening) : OPEN_CELL)
      : status === "blocked" ? div().w(12).flex_none().text_size(12).text_color(t.blocked).child("●")
      : status === "working" && drawn ? ball(ballCell(this.ballTick))
      : status === "working" ? svg(ICON("spinner")).size(11).flex_none().text_color(t.working).when(!shared("ui.calm"), (el) => el.spin(900))
      : shell && drawn ? ball(spinCell(this.ballTick))
      : shell ? svg(ICON("terminal")).size(11).flex_none().text_color(t.working)
      : drawn ? ball(STILL_CELL)
      : h_flex().size(icon ? 14 : 10).flex_none().rounded(icon ? 4 : 5).bg(fill).items_center().justify_center()
        .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(9).text_color(inkOn(fill))));
  }

  // The number a card sorts by: its ticket or issue key's number, else its PR's, else the first
  // ticket or PR its sessions work on. Cards with none go last, in drag order.
  sortNumber(space, ctx) {
    const agents = ctx.allAgents.filter((a) => a.space === space.id);
    const texts = [space.name, ...space.tabs.map((x) => x.name), ...agents.map((a) => a.title), space.branch];
    const key = texts.map((x) => x?.match(TICKET_KEY)?.[1]).find(Boolean);
    if (key) return Number(key.split("-").pop());
    const pr = ctx.prs.find((p) => space.branch && p.branch === space.branch);
    if (pr?.number) return pr.number;
    const work = Object.values(shared(WORK)?.sessions ?? {}).filter((w) => w.space === space.id);
    const found = work.flatMap((w) => w.tickets)[0] ?? null;
    if (found) return Number(found.split("-").pop());
    const n = work.flatMap((w) => w.prs).find((p) => p.number)?.number ?? Number(space.name.match(/#(\d+)/)?.[1]);
    return Number.isFinite(n) && n > 0 ? n : Infinity;
  }

  card(t, space, ctx) {
    const { rows, mine } = this.childRows(space, ctx);
    const tabCount = new Set(mine.map((p) => p.tab)).size; // the agent viewer tab is not counted
    const open = this.expanded.get(space.id) ?? space.active;
    const spaceAgents = ctx.allAgents.filter((a) => a.space === space.id);

    // Its ticket: the space's name, a tab's name, an agent's title, or the branch.
    const texts = [space.name, ...space.tabs.map((x) => x.name), ...spaceAgents.map((a) => a.title), space.branch];
    const key = texts.map((x) => x?.match(TICKET_KEY)?.[1]?.toUpperCase()).find(Boolean) ?? null;
    const ticket = key ? ctx.tasks.tickets.get(key) : null;
    // Every ticket and PR it works on: the name's key and branch, plus what its sessions created,
    // were handed or reviewed (pollWork). The buttons open all of them.
    const work = Object.values(shared(WORK)?.sessions ?? {}).filter((w) => w.space === space.id);
    // Buttons cleared by hand (right-click a button: clearMenu) stay hidden; new finds still show.
    const cleared = (shared(CLEARED) ?? {})[space.id] ?? {};
    const keys = uniqueBy([key, ...work.flatMap((w) => w.tickets)], (k) => k).filter((k) => k && !(cleared.tickets ?? []).includes(k));
    const { jiraBase } = ctx.tasks;
    const on = sourcesOn();
    // Linear takes RPT/RIP keys and the keys it knows (with Jira off, every key); Jira never gets an RPT/RIP key.
    const linearKeys = on.linear ? keys.filter((k) => LINEAR_KEY.test(k) || !on.jira || ctx.tasks.issues.has(k)) : [];
    const issues = linearKeys.map((k) => ({ kind: "linear", key: k, url: ctx.tasks.issues.get(k)?.url ?? (LINEAR_KEY.test(k) ? linearUrl(k) : "") }));
    const tickets = (on.jira ? keys.filter((k) => !linearKeys.includes(k) && !LINEAR_KEY.test(k)) : []).map((k) => ({ kind: "ticket", key: k,
      url: ctx.tasks.tickets.get(k)?.url ?? (jiraBase ? `${jiraBase}/browse/${k}` : "") }));
    const prs = uniqueBy([
      ctx.prs.find((p) => space.branch && p.branch === space.branch),
      ...ctx.prs.filter((p) => keys.includes(p.ticket)),
      ...work.flatMap((w) => w.prs).map((p) => ctx.prs.find((x) => x.url === p.url) ?? p),
    ], (p) => p.url).filter((p) => !(cleared.prs ?? []).includes(p.url));
    const prName = (p) => `${(p.repo ?? "").split("/").pop()} #${p.number}`;
    // A PR with merge conflicts turns the GitHub button red (tasks.snapshot's `conflicts`).
    const conflicted = prs.filter((p) => p.conflicts);
    // A name given by hand stays the title; a bare ticket key as the name gets its summary.
    // An unnamed space (called after its folder) is titled by its ticket, when it has one.
    const bareKey = space.named && TICKET_KEY.exec(space.name)?.[0] === space.name.trim();
    const title = space.named && !bareKey ? space.name : ticket ? `${ticket.key} ${ticket.summary}` : space.name;
    const folder = mine.find((p) => p.cwd)?.cwd ?? space.folder;
    const fill = fillOf(t, (shared("space.colors") ?? {})[space.id] ?? "ansi6");
    const icon = (shared("space.icons") ?? {})[space.id];
    const d = this.balls?.[space.id] ?? "classic";
    const drawn = this.ballsReady.has(d);
    // Herdr's space.status ranks done above working, so one finished sub-agent would stop the ball
    // while its parent still works: the card ranks its own rows, working above done.
    const status = rollupStatus(rows.map((r) => r.status)) ?? space.status;
    this.spaceStatus.set(space.id, status);
    this.marks.set(space.id, { status, drawn, d, shell: rows.some((r) => r.shell), fill, icon });
    const mark = this.ballViews.get(space.id) ?? this.markView(space.id);
    // Collapsed, the card shows its most urgent top-level agent (newest first among equals), never a
    // sub-agent: those rows are "agent-" (Agent tool) and "sub-" (child terminals). The mark still
    // rolls the sub-agents in, so a working child keeps the card in progress.
    const latest = rows.filter((r) => r.status && !/^(agent|sub)-/.test(r.id))
      .sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || (b.at ?? 0) - (a.at ?? 0))[0];
    const menuHeight = 44 + 30 * (this.agentChoices.length + (space.active ? 4 : 3));
    const flows = flowsOf(this.flows ?? [], space, { cwds: mine.map((p) => p.cwd).filter(Boolean), key });
    for (const p of prs) this.ciWant?.set(p.url, Date.now());
    const ci = prs.map((p) => this.ci?.[p.url]).filter(Boolean);

    // Narrow sidebar: the Poké Ball above the Pokémon, one card per dev workspace.
    if (ctx.compact) {
      return v_flex().id(`card-${space.id}`).mx(4).mt(6).py(6).gap(4).flex_none().items_center().rounded(10)
        .bg(space.active ? t.surface : t.chrome).border_1().border_color(space.active ? t.input : t.border)
        .cursor_pointer().hover((s) => s.border_color(t.input)).tooltip(title)
        .on_click(() => run("space.select", { id: space.id }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "menu-spaces", kind: "popup", width: 200, height: 290, props: { tab: "space", target: { id: space.id } } });
        })
        .child(mark)
        .when(this.pokemonReady && Boolean(this.pokemon?.[space.id]), (el) => el.child(this.pokemonButton(space, { compact: true })))
        .when(flows.length > 0, (el) => el.child(flowBars(t, `cf-${space.id}`, flows, true)))
        .when(ci.length > 0, (el) => el.child(ciBars(t, `cc-${space.id}`, ci, true)));
    }

    return v_flex().id(`card-${space.id}`).mx(8).mt(8).p(8).gap(3).flex_none().rounded(10)
      .bg(space.active ? t.surface : t.chrome)
      .border_1().border_color(space.active ? t.input : t.border)
      .cursor_pointer().hover((s) => s.border_color(t.input))
      .on_click(() => run("space.select", { id: space.id }))
      .when(this.moved && this.cardDrag === space.id && this.dropTarget && this.dropTarget !== space.id, (el) => el.opacity(0.5))
      // A press on the card (not on a tab row) starts a card drag, which reorders the dev workspaces.
      .on_mouse_down("left", (e) => { if (!isLocked(space.id) && shared(SORT) === "manual") { this.cardDrag = space.id; this.dropTarget = null; this.arm(e); } })
      .on_hover((on, cx) => {
        if (!this.moved || !this.cardDrag || isLocked(space.id)) return;
        if (on) this.dropTarget = space.id; else if (this.dropTarget === space.id) this.dropTarget = null;
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        const moved = this.moved, c = this.cardDrag;
        this.cardDrag = null; this.dropTarget = null; this.press = null; this.moved = false;
        if (!moved) { cx.notify(); return; }
        // space.move takes a 1-based place among all spaces; the target's place is where it lands.
        if (c && c !== space.id) run("space.move", { id: c, index: spaces().findIndex((s) => s.id === space.id) + 1 });
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu-spaces", kind: "popup", width: 200, height: 290, props: { tab: "space", target: { id: space.id } } });
      })
      .child(h_flex().px(4).gap(7).items_center()
        .child(mark)
        .when(this.pokemonReady && Boolean(this.pokemon?.[space.id]), (el) => el.child(this.pokemonButton(space, title)))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).tooltip(title).child(title))
        .when(isLocked(space.id), (el) => el.child(this.iconButton(t, `lock-${space.id}`, "mods/file-icons/ui/lock.svg",
          "Locked: it cannot be closed, and its tabs stay here. Click to unlock.", () => setLocked(space.id, false), true, t.muted)))
        .child(div().id(`fold-${space.id}`).p(2).rounded(4).text_color(t.dim).cursor_pointer().tooltip(open ? "Collapse" : "Expand")
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.expanded.set(space.id, !open); cx.notify(); })
          .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(11))))
      .child(h_flex().px(4).gap(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim)
          .child(space.branch ? `${basename(folder)} · ${space.branch}` : basename(folder)))
        .when(on.linear, (el) => el.child(this.iconButton(t, `linear-${space.id}`, LINEAR,
          issues.length ? `Open ${issues.map((x) => x.key).join(", ")}` : "No issue here: opens the Linear board",
          (cx, e) => (e?.modifiers?.control ? this.openClearMenu(space, issues, tickets, prs, cleared) : openAll(null, issues, { tab: "linear" }, space.id)), issues.length > 0, LINEAR_INDIGO, issues.length)
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openClearMenu(space, issues, tickets, prs, cleared); })))
        .when(on.jira, (el) => el.child(this.iconButton(t, `jira-${space.id}`, JIRA,
          tickets.length ? `Open ${tickets.map((x) => x.key).join(", ")}` : "No ticket here: opens the Jira board",
          // Ctrl+click: the Mac's right-click without a second button.
          (cx, e) => (e?.modifiers?.control ? this.openClearMenu(space, issues, tickets, prs, cleared) : openAll(cx, tickets, { tab: "jira" }, space.id)), tickets.length > 0, JIRA_BLUE, tickets.length)
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openClearMenu(space, issues, tickets, prs, cleared); })))
        .when(on.github, (el) => el.child(this.iconButton(t, `gh-${space.id}`, GITHUB,
          (prs.length ? `Open ${prs.map(prName).join(", ")}` : "No PR here: opens My PRs")
            + (conflicted.length ? `\nMerge conflicts: ${conflicted.map(prName).join(", ")}` : ""),
          (cx, e) => (e?.modifiers?.control ? this.openClearMenu(space, issues, tickets, prs, cleared) : openAll(cx, prs.map((p) => ({ kind: "pr", url: p.url })), { tab: "mine" }, space.id)), prs.length > 0, conflicted.length ? t.blocked : null, prs.length)
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openClearMenu(space, issues, tickets, prs, cleared); }))))
      .when(flows.length > 0, (el) => el.child(flowBars(t, `f-${space.id}`, flows, false, this.flowsOpen?.has(space.id),
        (cx) => { this.flowsOpen ??= new Set(); this.flowsOpen.has(space.id) ? this.flowsOpen.delete(space.id) : this.flowsOpen.add(space.id); cx.notify(); })))
      .when(ci.length > 0, (el) => el.child(ciBars(t, `c-${space.id}`, ci, false)))
      .when(!open, (el) => el.when(Boolean(latest), (el) => el.child(this.row(t, { ...latest, depth: 0 }))))
      .when(open, (el) => el
        .child(h_flex().px(4).pt(3).gap(4).items_center()
          .child(div().flex_1().text_size(12).text_color(t.dim).child(`${tabCount} tab${tabCount === 1 ? "" : "s"}`))
          .child(this.iconButton(t, `add-${space.id}`, "plus", "Add to this dev workspace", () => openOverlay({
            mod: "space-panel", kind: "popup", width: 240, height: menuHeight, props: { addMenu: { space: space.id, active: space.active, folder } },
          }))))
        .children(rows.length ? rows.map((r) => this.row(t, r))
          : [div().px(6).py(4).text_size(12).text_color(t.dim).child("No tabs yet. Add one with +.")]));
  }

  // Builds the animated sprite of each Pokémon on a card (pokemon-sprites.js), once, one at a time.
  // Map values: the sprite's meta, { none, at } (no sprite anywhere), { retryAt } (network failure), "pending".
  loadSprites(cx) {
    // Update sprites (space-new's Edit dialog) sets shared SPRITE_REFRESH: anything older is fetched again.
    const since = shared(SPRITE_REFRESH) ?? 0;
    const inUse = [...new Set(Object.keys(this.pokemon ?? {}).map((id) => this.keyOf(id)))];
    this.publishSpriteProgress(inUse, since);
    this.logSprites(cx, since);
    if (this.loadingSprite) return;
    // Sprites from an older recipe (pokemon-sprites.js's VERSION) are rebuilt too.
    // A load that failed on the network ({ retryAt }) is tried again after SPRITE_RETRY_MS.
    const stale = (s) => s === undefined || (s?.version && s.version !== SPRITE_VERSION) || (s?.retryAt && Date.now() > s.retryAt)
      || ((s?.version || s?.none) && (s.built ?? s.at ?? 0) < since);
    const n = inUse.find((d) => stale(this.sprites.get(d)));
    if (!n) return;
    this.loadingSprite = true;
    this.sprites.set(n, "pending");
    cx.spawn(async (cx) => {
      const got = await loadSprite(dexOf(n), since, isShinyKey(n)).catch(() => ({ retryAt: Date.now() + SPRITE_RETRY_MS }));
      this.sprites.set(n, got ?? { none: true, at: Date.now() });
      this.loadingSprite = false;
      cx.notify();
    });
  }

  // Logs what SpriteCollab added since the last Update sprites (sprite-update.mjs), for the Edit dialog.
  // It runs here because closing the dialog would cancel it.
  logSprites(cx, since) {
    if (!since) return;
    const log = shared(SPRITE_LOG);
    if (log?.since === since && (log.state === "done" || Date.now() - log.at < (log.state === "failed" ? SPRITE_RETRY_MS : SPRITE_LOG_MS))) return;
    const publish = (state) => setShared(SPRITE_LOG, { since, state, at: Date.now() });
    publish("running");
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${appHome()}/mods/space-panel/sprite-update.mjs`, String(since)], { timeout: SPRITE_LOG_MS }).catch(() => null);
      publish(r?.code === 0 ? "done" : "failed");
      cx.notify();
    });
  }

  // How far an Update sprites run is, for the Edit dialog: shared SPRITE_PROGRESS { since, done, total }.
  publishSpriteProgress(inUse, since) {
    if (!since) return;
    const settled = (s) => s?.retryAt || ((s?.version || s?.none) && (s.built ?? s.at ?? 0) >= since);
    const next = { since, total: inUse.length, done: inUse.filter((d) => settled(this.sprites.get(d))).length,
      failed: inUse.filter((d) => this.sprites.get(d)?.retryAt).length };
    if (JSON.stringify(next) !== JSON.stringify(shared(SPRITE_PROGRESS) ?? {})) setShared(SPRITE_PROGRESS, next);
  }

  // Draws the balls' frames one design at a time: those on cards first, then the rest, whose
  // still frames the Edit dialog shows.
  loadBalls(cx) {
    if (this.loadingBall) return;
    const inUse = new Set(Object.values(this.balls ?? {}));
    const d = [...BALLS.filter((x) => inUse.has(x)), ...BALLS].find((x) => !this.ballsReady.has(x) && !this.ballFailed?.has(x));
    if (!d) return;
    this.loadingBall = true;
    cx.spawn(async (cx) => {
      if (await makeBallFrames(d)) this.ballsReady.add(d);
      else (this.ballFailed ??= new Set()).add(d);
      this.loadingBall = false;
      cx.notify();
    });
  }

  // The animated GIF, fitted into w x h keeping its shape; else (and until it is built) the still
  // icon. image() steps a GIF only when the window redraws, so beside it a speck pulses natively
  // (no script runs for it) and keeps the window redrawing.
  // key: spriteKey; until a shiny's sprite is built, the normal still icon stands in.
  pokemonArt(key, w, h) {
    const n = dexOf(key);
    const sprite = this.sprites.get(key);
    const fit = sprite?.path && !shared("ui.calm") ? Math.min(w / sprite.w, h / sprite.h) : 0; // calm: the still icon
    return fit ? h_flex().items_center()
        .child(image(sprite.path).w(Math.round(sprite.w * fit)).h(Math.round(sprite.h * fit)))
        .child(div().w(1).h(1).bg("#000000").loop("opacity", { from: 0, to: 0.01, period: 1000 }))
      : (({ w: iw, h: ih }) => image(`${POKEMON_DIR}/${n}.png`).w(iw).h(ih))(iconBox(n, Math.round(h * 5 / 6)));
  }

  // The dev workspace's Pokémon beside its title; a click plays its cry and opens the Edit dialog.
  // Resting the pointer on it opens a card with the sprite at up to its GIF's own size (scaling
  // past it blurs the pixels), its name and its National Dex number; a click on the card cries too.
  // compact (the narrow sidebar): a click cries and selects the dev workspace, with no Edit dialog.
  pokemonButton(space, { compact = false } = {}) {
    const t = theme();
    const n = this.pokemon[space.id];
    const key = this.keyOf(space.id);
    const shiny = isShinyKey(key);
    const slot = div().id(`poke-${space.id}`).w(30).h(20).flex_none().flex().items_center().justify_center().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const cry = this.cries.get(n);
        if (cry) playSound(cry);
        if (compact) run("space.select", { id: space.id });
        else openOverlay({ mod: "space-new", kind: "dialog", width: 560, height: 680, props: { edit: space.id } });
      })
      .child(this.pokemonArt(key, 30, 24));
    const sprite = this.sprites.get(key);
    const w = sprite?.path ? Math.min(sprite.w, CARD_ART) : CARD_ART, h = sprite?.path ? Math.min(sprite.h, CARD_ART) : CARD_ART * 3 / 4;
    return HoverCard.new(`poke-card-${space.id}`).open_delay(250).close_delay(150).anchor("top_left")
      .trigger(slot)
      .content(v_flex().id(`poke-card-body-${space.id}`).w(160).p(12).gap(6).items_center().rounded(10).bg(t.popover).border_1().border_color(t.border)
        .cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); const cry = this.cries.get(n); if (cry) playSound(cry); })
        .child(div().w(CARD_ART).h(CARD_ART).flex().items_center().justify_center().child(this.pokemonArt(key, w, h)))
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(nameOf(n)))
        .when(shiny, (el) => el.child(div().px(8).h(18).flex().items_center().rounded(9).bg(t.working).text_color("#1b1b1b").text_size(11).font_semibold().child("✦ Shiny")))
        .child(div().text_size(12).text_color(t.muted).child(`No. ${String(n).padStart(4, "0")}`)));
  }

  keyOf(spaceId) {
    return spriteKey(this.pokemon?.[spaceId], this.shiny?.[spaceId]);
  }

  arm(e) {
    this.press = { x: e.position.x, y: e.position.y };
    this.moved = false;
  }

  // Moving a dev workspace's only tab closes it (herdr closes a space with no tabs), so moveMenu
  // asks here first.
  moveConfirm(t) {
    const m = props().moveConfirm;
    const close = () => closeOverlay(props().overlay);
    const yes = () => { close(); setShared(MOVE_REQUEST, { move: m.move, target: m.target, folder: m.folder, at: Date.now() }); };
    const button = (id, label, bg, fg, onClick) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88))
      .on_click(onClick).child(label);
    return v_flex().id("move-confirm").track_focus(this.handle).size_full().p(18).gap(12).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter") yes(); else if (e.key === "escape") close(); else return;
        cx.stop_propagation();
      })
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(`Close "${m.from}"?`))
      .child(div().text_color(t.muted).child(`"${m.move.label}" is its only tab. Moving it to "${m.to}" closes "${m.from}".`))
      .child(div().flex_1())
      .child(h_flex().gap(8).justify_end()
        .child(button("no", "Cancel", t.popover, t.foreground, close))
        .child(button("yes", "Move and close", t.blocked, "#ffffff", yes)));
  }

  // herdr has no "move tab to space" command. Parking takes a terminal's pane away and keeps
  // it running; keeping it again opens it as a tab in the selected space. A source tab left with
  // only mod panes is closed, and a mod-only tab (Files) is reopened in the target's folder.
  // A locked dev workspace's tabs may move too; canMove keeps its last tab.
  moveTab(move, target, targetFolder) {
    if (!canMove(move)) return;
    const inTab = panes().filter((p) => p.tab === move.tab);
    const terms = inTab.filter((p) => p.terminal);
    const mods = inTab.filter((p) => !p.terminal);
    if (!terms.length) {
      // A file tab reopens on the same file (file-view records it in shared "file.tabs").
      const files = shared("file.tabs") ?? {};
      run("tab.close", { id: move.tab });
      for (const p of mods) {
        const was = files[p.pane];
        run("tab.new", { space: target.id, mod: p.mod, name: move.name ?? "Files", props: was ? { root: was.root, ...(was.file ? { file: was.file } : {}) } : { root: targetFolder } });
      }
      return;
    }
    for (const p of terms) run("terminal.park", { terminal: p.terminal });
    this.pending.push({
      stage: "parking", terminals: terms.map((p) => p.terminal), kept: 0, target: target.id,
      from: move.tab, name: move.name, closeFrom: mods.length > 0, at: Date.now(),
    });
  }

  // park and keep are applied later by the core, and a keep sent before its park lands is lost
  // (the terminal ends up running with no pane). So each step waits for the last one to show.
  settle(allPanes) {
    if (!this.pending.length) return;
    const paneOf = (address) => allPanes.find((p) => p.terminal === address);
    this.pending = this.pending.filter((job) => {
      if (Date.now() - job.at > 20000) {
        // Never leave a terminal without a pane: put any stragglers in the selected space.
        for (const address of job.terminals) if (!paneOf(address)) run("terminal.keep", { terminal: address, place: "tab" });
        return false;
      }
      if (job.stage === "parking") {
        if (job.terminals.some(paneOf)) return true;
        run("space.select", { id: job.target });
        job.stage = "keeping";
      }
      if (job.stage === "keeping") {
        const last = job.kept > 0 ? paneOf(job.terminals[job.kept - 1]) : null;
        if (job.kept > 0 && !last) return true;
        if (job.kept < job.terminals.length) {
          run("terminal.keep", { terminal: job.terminals[job.kept], place: job.kept === 0 ? "tab" : "right" });
          job.kept += 1;
          return true;
        }
        const first = paneOf(job.terminals[0]);
        if (!first) return true;
        // A kept tab is named after its terminal ("t15"); "" gives an unnamed one its number back.
        run("tab.rename", { id: first.tab, name: job.name ?? "" });
        if (job.closeFrom && allPanes.some((p) => p.tab === job.from)) run("tab.close", { id: job.from });
        return false;
      }
      return false;
    });
  }

  // Popups: what + brings into a dev workspace, and how a new dev workspace starts.
  popup(t, items, heading) {
    const pick = (action) => () => { closeOverlay(props().overlay); action(); };
    return v_flex().size_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(heading))
      .children(items.map((it) => h_flex().id(`pick-${it.id}`).h(30).px(8).gap(9).flex_none().items_center().rounded(7)
        .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click(pick(it.action))
        .child(it.program ? programIcon(it.program, t.muted) : svg(ICON(it.icon)).size(14).flex_none().text_color(it.tint ?? t.muted))
        .child(div().flex_1().truncate().child(it.label))));
  }

  addMenu(t) {
    const { space, active, folder } = props().addMenu;
    return this.popup(t, [
      ...this.agentChoices.map((a) => ({ id: `agent-${a.key}`, label: a.name, program: a, action: () => run("tab.new", { space, argv: a.run, folder }) })),
      { id: "term-tab", label: "Terminal", icon: "terminal", action: () => run("tab.new", { space, folder }) },
      ...(active ? [{ id: "term-split", label: "Terminal beside this pane", icon: "panel-right", action: () => run("terminal.open", { place: "right", folder }) }] : []),
      { id: "files", label: "Files", icon: "files", action: () => run("tab.new", { space, name: "Files", mod: "file-view", props: { root: folder } }) },
    ], "Add to this dev workspace");
  }

  rename() {
    const m = props().rowMenu;
    // An empty name gives the tab its number again; the card then shows the lead pane's name.
    run("tab.rename", { id: m.tab, name: this.newName.value().trim() });
    closeOverlay(props().overlay);
  }

  // Right-click on a card's Linear, Jira or GitHub button: clear its issues, tickets or PRs (or
  // all) from this space's buttons (shared CLEARED: Linear and Jira keys under tickets, PR urls),
  // or bring cleared ones back.
  openClearMenu(space, issues, tickets, prs, cleared) {
    const hidden = (cleared.tickets?.length ?? 0) + (cleared.prs?.length ?? 0);
    const kinds = [issues.length, tickets.length, prs.length].filter(Boolean).length;
    const lines = kinds + (kinds > 1 ? 1 : 0) + (hidden ? 1 : 0) || 1;
    openOverlay({ mod: "space-panel", kind: "popup", width: 220, height: 40 + 30 * lines,
      props: { clearMenu: { space: space.id, issues: issues.map((x) => x.key), tickets: tickets.map((x) => x.key), prs: prs.map((p) => p.url), hidden } } });
  }

  clearMenu(t) {
    const m = props().clearMenu;
    const set = (fn) => {
      const all = { ...(shared(CLEARED) ?? {}) };
      const known = new Set(spaces().map((s) => s.id));
      for (const id of Object.keys(all)) if (!known.has(id)) delete all[id]; // closed spaces
      const cur = all[m.space] ?? { tickets: [], prs: [] };
      all[m.space] = fn({ tickets: cur.tickets ?? [], prs: cur.prs ?? [] });
      setShared(CLEARED, all);
      closeOverlay(props().overlay);
    };
    const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
    const issues = m.issues ?? [];
    const items = [
      issues.length && { id: "linear", icon: "x", label: `Clear Linear (${n(issues.length, "issue", "issues")})`,
        run: () => set((c) => ({ ...c, tickets: [...c.tickets, ...issues] })) },
      m.tickets.length && { id: "jira", icon: "x", label: `Clear Jira (${n(m.tickets.length, "ticket", "tickets")})`,
        run: () => set((c) => ({ ...c, tickets: [...c.tickets, ...m.tickets] })) },
      m.prs.length && { id: "gh", icon: "x", label: `Clear GitHub (${n(m.prs.length, "PR", "PRs")})`,
        run: () => set((c) => ({ ...c, prs: [...c.prs, ...m.prs] })) },
      [issues, m.tickets, m.prs].filter((x) => x.length).length > 1 && { id: "all", icon: "x", label: "Clear all",
        run: () => set((c) => ({ tickets: [...c.tickets, ...issues, ...m.tickets], prs: [...c.prs, ...m.prs] })) },
      m.hidden && { id: "restore", icon: "plus", label: `Show ${n(m.hidden, "cleared item", "cleared items")} again`,
        run: () => set(() => ({ tickets: [], prs: [] })) },
    ].filter(Boolean);
    return v_flex().size_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("This space's buttons"))
      .children(items.length ? items.map((it) => h_flex().id(`clear-${it.id}`).h(30).px(8).gap(9).flex_none().items_center().rounded(7)
        .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click(() => it.run())
        .child(svg(ICON(it.icon)).size(14).flex_none())
        .child(div().flex_1().truncate().child(it.label)))
        : [div().px(8).text_size(12).text_color(t.dim).child("No tickets or PRs here.")]);
  }

  rowMenu(t) {
    const m = props().rowMenu;
    if (this.moving) return this.moveMenu(t, m);
    if (!this.renaming) {
      const items = rowActions(m).map((a) => ({ ...a, action: a.run ?? (() => {}) }));
      const pick = (a) => (_e, cx) => {
        if (a.id === "rename") { this.renaming = true; this.newName.focus(); cx.notify(); return; }
        if (a.id === "move") { this.moving = true; cx.notify(); return; }
        closeOverlay(props().overlay);
        a.action();
      };
      return v_flex().size_full().p(5).bg(t.popover).text_size(12.8)
        .child(div().px(8).pt(4).pb(6).truncate().text_size(11).text_color(t.dim).child(m.label ?? "Pane"))
        .children(items.map((it) => h_flex().id(`row-${it.id}`).h(30).px(8).gap(9).flex_none().items_center().rounded(7)
          .text_color(it.id === "close" || it.id === "kill" ? t.blocked : t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
          .on_click(pick(it))
          .child(svg(ICON(it.icon)).size(14).flex_none())
          .child(div().flex_1().truncate().child(it.label))));
    }
    return v_flex().id("rename-tab").track_focus(this.handle).size_full().p(10).gap(8).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(div().text_size(11).text_color(t.dim).child("Rename tab (Enter saves)"))
      .child(h_flex().h(30).px(8).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
        .child(Input.new(this.newName).flex_1().h_full().text_color(t.foreground)));
  }

  // Move to…: the tab's other dev workspaces. The move runs in the sidebar copy (it owns settle()),
  // through the same MOVE_REQUEST as a drop; moving a dev workspace's only tab asks first.
  moveMenu(t, m) {
    const from = spaces().find((s) => s.id === m.move.space);
    const go = (s) => () => {
      closeOverlay(props().overlay);
      if (!canMove(m.move)) return;
      if (from && from.tabs.length <= 1) {
        openOverlay({ mod: "space-panel", kind: "dialog", width: 400, height: 180, props: {
          moveConfirm: { move: m.move, target: s.id, folder: s.folder, from: from.name, to: s.name },
        } });
      } else setShared(MOVE_REQUEST, { move: m.move, target: s.id, folder: s.folder, at: Date.now() });
    };
    // The popup sizes to its content, so the list needs its own height (flex_1 collapses to 0).
    const targets = moveTargets(m.move.space);
    return v_flex().size_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).truncate().text_size(11).text_color(t.dim).child(`Move "${m.label ?? "tab"}" to`))
      .child(v_flex().id("move-targets").flex_none().h(30 * Math.min(7, targets.length)).overflow_y_scrollbar()
        .children(targets.map((s) => h_flex().id(`move-${s.id}`).h(30).px(8).gap(9).flex_none().items_center().rounded(7)
          .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
          .on_click(go(s))
          .child(svg(ICON("folder")).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().truncate().child(s.name))
          .when(isLocked(s.id), (el) => el.child(svg("mods/file-icons/ui/lock.svg").size(11).flex_none().text_color(t.dim))))));
  }

  newMenu(t) {
    const { root } = props().newMenu;
    const on = sourcesOn();
    return this.popup(t, [
      on.linear && { id: "from-linear", label: "From a Linear issue", icon: LINEAR, tint: LINEAR_INDIGO, action: () => openTask({ tab: "linear" }) },
      on.jira && { id: "from-jira", label: "From a Jira ticket", icon: JIRA, tint: JIRA_BLUE, action: () => openTask({ tab: "jira" }) },
      on.github && { id: "from-gh", label: "From a GitHub PR", icon: GITHUB, tint: t.foreground, action: () => openTask({ tab: "mine" }) },
      { id: "custom", label: "Custom…", icon: "square-pen", action: () => openOverlay({ mod: "space-new", kind: "dialog", width: 560, height: 620, props: { newDev: root } }) },
    ].filter(Boolean), "New dev workspace");
  }

  render(_cx) {
    const t = theme();
    if (props()?.addMenu) return this.addMenu(t);
    if (props()?.newMenu) return this.newMenu(t);
    if (props()?.rowMenu) return this.rowMenu(t);
    if (props()?.clearMenu) return this.clearMenu(t);
    if (props()?.moveConfirm) return this.moveConfirm(t);
    this.pokemon = pokemonFor(spaces().map((s) => s.id));
    this.shiny = shared(SHINY) ?? {};
    this.loadSprites(_cx);
    this.loadCries(_cx);
    this.balls = ballsFor(spaces().map((s) => s.id));
    this.loadBalls(_cx);
    this.anyWorking = spaces().some((s) => (this.spaceStatus.get(s.id) ?? s.status) === "working");
    const waiting = new Set(spaces().filter((s) => (this.spaceStatus.get(s.id) ?? s.status) === "blocked").map((s) => s.id));
    for (const id of waiting) if (!this.openedAt.has(id)) this.openedAt.set(id, this.ballTick);
    for (const id of this.openedAt.keys()) if (!waiting.has(id)) this.openedAt.delete(id);
    this.anyWaiting = this.openedAt.size > 0;

    const request = shared(MOVE_REQUEST);
    if (request && Number(request.at) > this.lastMove) {
      this.lastMove = Number(request.at);
      this.moveTab(request.move, { id: request.target }, request.folder);
    }

    const activeSpace = spaces().find((s) => s.active);
    const rootOf = shared("space.root") ?? {};
    const root = (shared("roots") ?? []).find((r) => r.id === (activeSpace ? rootOf[activeSpace.id] : null));
    const mine = spaces().filter((s) => root && rootOf[s.id] === root.id);
    const tasks = tasksIndex();
    const all = terminals();
    const ctx = {
      allPanes: withClaude(panes(), all), all, byAddress: new Map(all.map((x) => [x.address, x])), allAgents: agents(), tasks, light: isLight(t.background),
      prs: tasks.prs,
      compact: (this.width ?? Infinity) < COMPACT_PX,
    };
    this.settle(ctx.allPanes);
    setAgentOrder(ctx.allAgents.filter((a) => mine.some((s) => s.id === a.space)).map((a) => a.address));

    for (const id of this.marks.keys()) if (!mine.some((s) => s.id === id)) this.marks.delete(id);
    const byNumber = (shared(SORT) ?? "number") === "number";
    const nums = new Map(byNumber ? mine.map((s) => [s.id, this.sortNumber(s, ctx)]) : []);
    const ordered = byNumber ? [...mine].sort((a, b) => nums.get(a.id) - nums.get(b.id) || 0) : mine;
    const locked = ordered.filter((s) => isLocked(s.id));
    const open = ordered.filter((s) => !isLocked(s.id));
    const cardsOf = (s) => {
      // During a card drag, a line shows where the card will land: above the target when it
      // moves up, below when it moves down.
      const cue = this.cardDrag && this.dropTarget === s.id && this.cardDrag !== s.id
        ? (spaces().findIndex((x) => x.id === this.cardDrag) > spaces().findIndex((x) => x.id === s.id) ? "above" : "below") : null;
      const line = div().mx(12).mt(6).mb(-4).h(3).rounded(2).bg(t.accent);
      return [...(cue === "above" ? [line] : []), this.card(t, s, ctx), ...(cue === "below" ? [line] : [])];
    };

    const header = h_flex().px(16).pt(14).pb(6).gap(8).flex_none().items_center()
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(14).font_semibold().text_color(t.foreground).child(root?.name ?? "Workspace"))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(root?.folder ?? "")))
      .child(this.iconButton(t, "sort", "mods/space-panel/icons/sort-number.svg",
        byNumber ? "Sorted by ticket, issue or PR number. Click for your drag order." : "In your drag order. Click to sort by ticket, issue or PR number.",
        () => setShared(SORT, byNumber ? "manual" : "number"), true, byNumber ? t.accent : null))
      .when(Boolean(root), (el) => el.child(this.iconButton(t, "new-dev", "plus", "New dev workspace", () => openOverlay({
        mod: "space-panel", kind: "popup", width: 230, height: newMenuHeight(), props: { newMenu: { root: root.id } },
      }))));

    return v_flex().id("dev-workspaces").size_full().min_h(0).bg(t.chrome).text_size(13)
      .on_size_change((size, cx) => {
        const width = size.width / (settings().zoom || 1);
        if (Math.abs((this.width ?? -1) - width) < 1) return;
        this.width = width;
        cx.notify();
      })
      .on_mouse_move((e, cx) => {
        if (!this.press || this.moved) return;
        if (Math.hypot(e.position.x - this.press.x, e.position.y - this.press.y) < DRAG_START_PX) return;
        this.moved = true;
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.cardDrag) { this.cardDrag = null; this.dropTarget = null; this.press = null; this.moved = false; cx.notify(); }
      })
      .when(!ctx.compact, (el) => el.child(header))
      .when(ctx.compact && Boolean(root), (el) => el.child(h_flex().pt(10).pb(2).flex_none().justify_center()
        .child(this.iconButton(t, "new-dev", "plus", "New dev workspace", () => openOverlay({
          mod: "space-panel", kind: "popup", width: 230, height: newMenuHeight(), props: { newMenu: { root: root.id } },
        })))))
      .child(v_flex().id("dev-workspace-list").flex_1().min_h(0).pb(10).overflow_y_scroll()
        .when(locked.length > 0, (el) => el.child(this.lockedZone(t, locked.flatMap(cardsOf), ctx.compact)))
        .children(open.flatMap(cardsOf))
        .when(!mine.length, (el) => el.child(div().px(16).pt(6).text_size(12).text_color(t.dim).child("No dev workspaces yet. Add one with +."))));
  }

  // Locked dev workspaces sit on an accent-tinted backdrop (orange in ember) above the rest.
  lockedZone(t, cards, compact) {
    return v_flex().id("locked-zone").mx(compact ? 2 : 4).mt(8).pb(8).flex_none().rounded(12)
      .bg(tint(t.accent, "1f")).border_1().border_color(tint(t.accent, "66"))
      .when(!compact, (el) => el.child(h_flex().px(12).pt(7).gap(5).items_center().text_size(11).text_color(t.accent)
        .child(svg("mods/file-icons/ui/lock.svg").size(10).flex_none())
        .child("Locked")))
      .children(cards);
  }
}
