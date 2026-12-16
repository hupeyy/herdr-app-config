// Local dev servers: what each one is, whether it is up, and how to start or stop it in the
// herdr "servers" space. Start always types into a herdr terminal Alex can see; nothing runs hidden.
import os from "os";
import * as fs from "fs/promises";
import { exec, hc, home, spaces, panes, run, shared, setShared } from "herdr";
import { NODE_MAJOR, exe, pickVersion, fixedNodeDirs, versionRoots, dotnetDirs, command } from "./toolchain.js";
import { shellKind, parseLsofListen, parseSs, parseNetstat, parseLsofCwd, parsePsParents, parseEtime, WIN_PROCS, parseWinProcs } from "./platform.js";

const SPACE = "servers";
const OS = os.platform();
const WIN = OS === "windows";
const slash = (p) => p?.replace(/\\/g, "/") ?? null;
const HOME = () => slash(home());

export const APPS = [
  { id: "rp25", name: "Core app (RP_25)" },
  { id: "portal", name: "Client portal" },
  { id: "invoicing", name: "Client invoicing" },
  { id: "m3", name: "M3" },
  { id: "elevator", name: "Elevators" },
];

// Invoicing web and Elevator default to ports taken by Portal (4202) and RP_25 (4200), so they run
// on side ports (D-133), and the Invoicing API must allow the side origin through its CORS config.
export const SERVERS = [
  { id: "rp25-web", app: "rp25", name: "web", repo: "RP_25", port: 4200, node: true, cmd: "npm start" },
  { id: "rp25-api", app: "rp25", name: "API", repo: "RP_25_Backend", port: 5078, link: "/scalar",
    dotnet: true, env: { WorkOS__ApiKey: { file: ".config/rp25/workos-api-key" }, WorkOS__RequireSecureCookies: "false" },
    cmd: "dotnet run --project RP_25_Api --launch-profile http" },
  { id: "portal-web", app: "portal", name: "web", repo: "ClientPortal", port: 4202, node: true, cmd: "npm run start:local" },
  { id: "portal-api", app: "portal", name: "API", repo: "RP_25_Backend", sub: "microservices/client-portal", port: 5300,
    health: "/health", link: "/scalar", dotnet: true, cmd: "dotnet run --project src/ClientPortal.Api --launch-profile http" },
  { id: "invoicing-web", app: "invoicing", name: "web", repo: "RP_Client_Invoicing_Web", port: 4204, node: true,
    cmd: "npm start -- --port 4204" },
  { id: "invoicing-api", app: "invoicing", name: "API", repo: "RP_25_Backend", sub: "microservices/client-invoicing", port: 7210,
    health: "/health", link: "/swagger",
    dotnet: true, env: { Cors__WebOrigins__0: "http://localhost:4204", Cors__WebOrigins__1: "http://localhost:4202" },
    cmd: "dotnet run --project src/ClientInvoicing.Api" },
  { id: "m3-api", app: "m3", name: "API", repo: "RP_M3", sub: "microservices/m3-shared", port: 7220, health: "/health",
    link: "/swagger", dotnet: true, cmd: "dotnet run --project M3Shared.Api" },
  { id: "m3-web", app: "m3", name: "web", repo: "RP_M3_Web", port: 4203, node: true, cmd: "npm start" },
  { id: "elevator-web", app: "elevator", name: "web", repo: "ElevatorFrontend", port: 4205, node: true,
    cmd: "npm start -- --port 4205" },
  // ElevatorFrontend calls this API; no repo here owns it, so the panel only reports it.
  { id: "graphrag", app: "elevator", name: "graphrag API", port: 8004, statusOnly: true },
];

export const url = (s) => `http://localhost:${s.port}${s.link ?? ""}`;
// Repos live in ~/dev; an older Windows setup kept them in ~/Desktop/dev.
let devDir = null;
const dev = () => devDir ?? `${HOME()}/dev`;
async function findDev() {
  for (const d of devDir ? [] : [`${HOME()}/dev`, `${HOME()}/Desktop/dev`]) {
    if (await fs.readdir(d).then(() => true, () => false)) { devDir = d; break; }
  }
  return dev();
}

const out = async (cmd, args, timeout = 5000) => {
  const r = await exec(cmd, args, { timeout }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
};

async function waitFor(get, ms, what, cx) {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${what} did not appear`);
    await cx.sleep(150);
  }
}

// --- Status ---------------------------------------------------------------------------------

// pid -> { where, terminal } survives refreshes; only new pids cost hc calls.
const owners = new Map();

async function listeners() {
  if (WIN) return parseNetstat(await out("netstat", ["-ano"]));
  if (OS === "linux") {
    const ss = await out("ss", ["-Hltnp"]);
    if (ss !== null) return parseSs(ss);
  }
  return parseLsofListen(await out("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
}

// Windows has no cheap way to read another process's folder; probe() falls back to its terminal's.
async function folders(pids) {
  if (pids.length === 0 || WIN) return {};
  if (OS === "linux") {
    const found = {};
    for (const pid of pids) found[pid] = await out("readlink", [`/proc/${pid}/cwd`]);
    return found;
  }
  return parseLsofCwd(await out("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")]));
}

// Windows: one Get-CimInstance call answers parents and uptimes for a whole probe.
let winCache = null;
function winProcs() {
  if (!winCache || Date.now() - winCache.at > 2000) {
    winCache = { at: Date.now(), procs: out("powershell", ["-NoProfile", "-NonInteractive", "-Command", WIN_PROCS], 15000).then(parseWinProcs) };
  }
  return winCache.procs;
}

const parents = async () => (WIN ? (await winProcs()).parent : parsePsParents(await out("ps", ["-A", "-o", "pid=,ppid="])));

// Which herdr terminal a server runs in: walk the server's parent chain up to a terminal's
// foreground program. Only shell terminals are asked; agents do not host servers.
async function resolveOwners(pids) {
  const unknown = pids.filter((p) => !owners.has(p));
  if (unknown.length === 0) return;
  const parent = await parents();
  const ls = await hc(["ls", "--json"]).catch(() => null);
  const live = (JSON.parse(ls?.stdout || "{}").terminals ?? []).filter((t) => t.state === "live" && !t.agent);
  const fg = {};
  for (const t of live) {
    const g = await hc(["get", t.address, "--json"]).catch(() => null);
    const info = g?.stdout ? JSON.parse(g.stdout) : null;
    if (info?.foreground?.pid) {
      fg[info.foreground.pid] = { terminal: t.address, where: info.labels?.where ?? t.where ?? t.address, cwd: slash(info.foreground.cwd) };
    }
  }
  for (const pid of unknown) {
    let p = pid, hit = null;
    for (let i = 0; p && i < 12 && !hit; i++) { hit = fg[p]; p = parent[p]; }
    owners.set(pid, hit);
  }
}

function checkout(cwd) {
  if (!cwd) return null;
  cwd = slash(cwd);
  const m = cwd.startsWith(`${dev()}/worktrees/`) ? cwd.slice(dev().length + 11).split("/") : null;
  return m && m[1] ? `worktree ${m[1]}` : "base";
}

// One timed request to the health path, or to the root when there is none. ms is null with no answer.
async function ping(s) {
  const r = await exec("curl", ["-s", "-o", WIN ? "NUL" : "/dev/null", "-w", "%{http_code} %{time_total}", "-m", "2", `http://localhost:${s.port}${s.health ?? "/"}`], { timeout: 4000 }).catch(() => null);
  const [code, secs] = (r?.stdout ?? "").trim().split(" ");
  const answered = Boolean(code) && code !== "000";
  return { code, ms: answered ? Math.round(Number(secs) * 1000) : null };
}

const healthOf = (p) => (p.code === "200" ? "healthy" : `health ${p.ms !== null ? p.code : "no answer"}`);

// Seconds each process has run.
async function uptimes(pids) {
  if (!pids.length) return {};
  if (WIN) return (await winProcs()).uptime;
  return parseEtime(await out("ps", ["-o", "pid=,etime=", "-p", pids.join(",")], 4000));
}

// One snapshot for every server: { [id]: { up, pid, cwd, checkout, owner, health, ms, uptime, mine } }.
export async function probe() {
  await findDev();
  const byPort = await listeners();
  const pids = [...new Set(SERVERS.map((s) => byPort[s.port]).filter(Boolean))];
  const lsCwd = await folders(pids);
  for (const pid of [...owners.keys()]) if (!pids.includes(pid)) owners.delete(pid);
  await resolveOwners(pids);
  const cwd = Object.fromEntries(pids.map((pid) => [pid, slash(lsCwd[pid]) ?? owners.get(pid)?.cwd ?? null]));
  // In parallel, so one slow server does not delay every row.
  const [pings, ages] = await Promise.all([
    Promise.all(SERVERS.map((s) => (byPort[s.port] ? ping(s) : null))),
    uptimes(pids),
  ]);
  const status = {};
  for (const [i, s] of SERVERS.entries()) {
    const pid = byPort[s.port] ?? null;
    const pane = ownPane(s);
    status[s.id] = {
      up: Boolean(pid), pid, cwd: cwd[pid] ?? null, checkout: checkout(cwd[pid]),
      owner: pid ? owners.get(pid) ?? null : null,
      health: pid && s.health ? healthOf(pings[i]) : null,
      ms: pings[i]?.ms ?? null,
      uptime: pid ? ages[pid] ?? null : null,
      // Panel-started = it runs in this server's own pane in the servers space (D-138).
      mine: Boolean(pid && pane && owners.get(pid)?.terminal === pane.terminal),
      pane: pane?.terminal ?? null,
    };
  }
  return status;
}

// --- Checkouts ------------------------------------------------------------------------------

// Base checkout first, then the repo's worktrees.
export async function worktrees(repo) {
  await findDev();
  const r = await exec("git", ["-C", `${dev()}/${repo}`, "worktree", "list", "--porcelain"], { timeout: 5000 }).catch(() => null);
  const paths = (r?.stdout ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
  return paths.length ? paths : [`${dev()}/${repo}`];
}

export const treeName = (path, repo) => (path === `${dev()}/${repo}` ? "base" : path.split("/").pop());

// --- Start and stop -------------------------------------------------------------------------

const serversSpace = () => spaces().find((sp) => sp.name === SPACE && !sp.machine);

export function ownPane(s) {
  const space = serversSpace();
  const tab = space?.tabs.find((t) => t.name === s.app);
  return tab ? panes().find((p) => p.tab === tab.id && p.name === s.id && p.terminal) ?? null : null;
}

async function ensurePane(s, folder, cx) {
  let space = serversSpace();
  if (!space) {
    run("space.new", { name: SPACE, folder: dev(), tab: s.app, focus: false });
    space = await waitFor(serversSpace, 8000, "The servers space", cx);
    setShared("space.locked", { ...(shared("space.locked") ?? {}), [space.id]: true });
  }
  let tab = space.tabs.find((t) => t.name === s.app);
  if (!tab) {
    run("tab.new", { name: s.app, space: space.id, folder, focus: false });
    tab = await waitFor(() => serversSpace()?.tabs.find((t) => t.name === s.app), 8000, `The ${s.app} tab`, cx);
  }
  const inTab = () => panes().filter((p) => p.tab === tab.id && p.terminal);
  await waitFor(() => inTab().length > 0, 8000, `A terminal in the ${s.app} tab`, cx);
  if (!inTab().some((p) => p.name === s.id)) {
    let target = inTab().find((p) => !p.name);
    if (!target) {
      const before = new Set(inTab().map((p) => p.pane));
      run("pane.split", { direction: "right", pane: inTab()[0].pane });
      target = await waitFor(() => inTab().find((p) => !before.has(p.pane)), 8000, `A new ${s.id} pane`, cx);
    }
    run("pane.rename", { pane: target.pane, name: s.id });
  }
  return waitFor(() => inTab().find((p) => p.name === s.id), 8000, `The ${s.id} pane`, cx);
}

// --- Toolchain: looked up per machine, kept once found ---------------------------------------

const isNode = async (bin) => (await out(bin, ["-v"]))?.startsWith(`v${NODE_MAJOR}.`) ?? false;

async function findNode() {
  if (await isNode("node")) return "";
  const dirs = fixedNodeDirs(OS, WIN ? null : await out("brew", ["--prefix", `node@${NODE_MAJOR}`]));
  for (const { root, bin } of versionRoots(OS, HOME())) {
    const v = pickVersion(await fs.readdir(root).catch(() => []));
    if (v) dirs.push(`${root}/${v}${bin}`);
  }
  for (const d of dirs) if (await isNode(`${d}/${exe(OS, "node")}`)) return d;
  throw new Error(`Node ${NODE_MAJOR} not found: install it (Homebrew node@${NODE_MAJOR}, nvm or fnm)`);
}

async function findDotnet() {
  for (const d of dotnetDirs(OS, HOME())) if (await out(`${d}/${exe(OS, "dotnet")}`, ["--version"])) return d;
  if (await out("dotnet", ["--version"])) return "";
  throw new Error("dotnet not found: install the .NET SDK");
}

const found = {};
async function tools(s) {
  if (s.node) found.node ??= await findNode();
  if (s.dotnet) found.dotnet ??= await findDotnet();
  return found;
}

// A fresh clone has no node_modules, and npm start then fails with "ng: command not found".
async function installStep(s, folder) {
  if (!s.node) return null;
  const names = await fs.readdir(folder).catch(() => null);
  if (!names || names.includes("node_modules")) return null;
  return names.includes("package-lock.json") ? "npm ci" : "npm install";
}

// The shell waiting in the pane ("posix", "pwsh", "cmd"), or null while a program runs there.
async function paneShell(terminal) {
  const g = await hc(["get", terminal, "--json"]).catch(() => null);
  if (g?.code !== 0) throw new Error(`could not read pane ${terminal}: ${g?.stderr?.trim() || "hc get failed"}`);
  const fg = JSON.parse(g.stdout).foreground;
  return fg ? shellKind(fg.name) : WIN ? "pwsh" : "posix";
}

export const folderFor = (s, checkoutPath) => (s.sub ? `${checkoutPath}/${s.sub}` : checkoutPath);

// Types the start command into the server's pane. Throws with a message for the row.
export async function start(s, checkoutPath, status, cx) {
  if (status?.up) throw new Error(`port ${s.port} is already taken by pid ${status.pid}`);
  const folder = folderFor(s, checkoutPath);
  const pane = await ensurePane(s, folder, cx);
  const kind = await paneShell(pane.terminal);
  if (!kind) throw new Error(`pane ${s.id} is busy; stop what runs there first`);
  const line = command(kind, s, folder, { tools: await tools(s), install: await installStep(s, folder), home: HOME() });
  const r = await hc(["send", pane.terminal, line]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "hc send failed");
  return pane.terminal;
}

export async function stop(s) {
  const pane = ownPane(s);
  if (!pane) throw new Error("only servers started from this panel can be stopped here");
  await hc(["interrupt", pane.terminal]);
}

// Stop, wait up to 20 s for the port to free, then start again in the same pane.
export async function restart(s, checkoutPath, cx) {
  await stop(s);
  const end = Date.now() + 20000;
  while ((await listeners())[s.port]) {
    if (Date.now() > end) throw new Error(`port ${s.port} did not free after Stop`);
    await cx.sleep(500);
  }
  owners.clear();
  return start(s, checkoutPath, null, cx);
}

// --- Links ----------------------------------------------------------------------------------

export async function openInChrome(s) {
  const u = url(s);
  const tries = WIN ? [["cmd", ["/d", "/c", "start", "", "chrome", u]], ["cmd", ["/d", "/c", "start", "", u]]]
    : OS === "linux" ? [["xdg-open", [u]]]
      : [["open", ["-a", "Google Chrome", u]], ["open", [u]]];
  for (const [cmd, args] of tries) if ((await exec(cmd, args).catch(() => null))?.code === 0) return;
}
