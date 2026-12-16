// Local dev servers: what each one is, whether it is up, and how to start or stop it in the
// herdr "servers" space. Start always types into a herdr terminal Alex can see; nothing runs hidden.
import { exec, hc, home, spaces, panes, run, shared, setShared } from "herdr";
import { NODE_MAJOR, pickVersion, nodeDirs, command } from "./toolchain.js";

const SPACE = "servers";
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "-zsh", "-bash"]);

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
    dotnet: true, env: ['WorkOS__ApiKey="$(cat ~/.config/rp25/workos-api-key)"', "WorkOS__RequireSecureCookies=false"],
    cmd: "dotnet run --project RP_25_Api --launch-profile http" },
  { id: "portal-web", app: "portal", name: "web", repo: "ClientPortal", port: 4202, node: true, cmd: "npm run start:local" },
  { id: "portal-api", app: "portal", name: "API", repo: "RP_25_Backend", sub: "microservices/client-portal", port: 5300,
    health: "/health", link: "/scalar", dotnet: true, cmd: "dotnet run --project src/ClientPortal.Api --launch-profile http" },
  { id: "invoicing-web", app: "invoicing", name: "web", repo: "RP_Client_Invoicing_Web", port: 4204, node: true,
    cmd: "npm start -- --port 4204" },
  { id: "invoicing-api", app: "invoicing", name: "API", repo: "RP_25_Backend", sub: "microservices/client-invoicing", port: 7210,
    health: "/health", link: "/swagger",
    dotnet: true, env: ["Cors__WebOrigins__0=http://localhost:4204", "Cors__WebOrigins__1=http://localhost:4202"],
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
const pause = (ms) => exec("sleep", [String(ms / 1000)]);
const dev = () => `${home()}/dev`;

async function waitFor(get, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${what} did not appear`);
    await pause(150);
  }
}

// --- Status ---------------------------------------------------------------------------------

// pid -> { where, terminal } survives refreshes; only new pids cost hc calls.
const owners = new Map();

async function listeners() {
  const r = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], { timeout: 5000 }).catch(() => null);
  const byPort = {};
  let pid = null;
  for (const line of (r?.stdout ?? "").split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") {
      const m = /:(\d+)$/.exec(line);
      if (m && !(m[1] in byPort)) byPort[m[1]] = pid;
    }
  }
  return byPort;
}

async function folders(pids) {
  if (pids.length === 0) return {};
  const r = await exec("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { timeout: 5000 }).catch(() => null);
  const out = {};
  let pid = null;
  for (const line of (r?.stdout ?? "").split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid) out[pid] = line.slice(1);
  }
  return out;
}

// Which herdr terminal a server runs in: walk the server's parent chain up to a terminal's
// foreground program. Only shell terminals are asked; agents do not host servers.
async function resolveOwners(pids) {
  const unknown = pids.filter((p) => !owners.has(p));
  if (unknown.length === 0) return;
  const ps = await exec("ps", ["-A", "-o", "pid=,ppid="], { timeout: 5000 }).catch(() => null);
  const parent = {};
  for (const line of (ps?.stdout ?? "").split("\n")) {
    const [a, b] = line.trim().split(/\s+/).map(Number);
    if (a) parent[a] = b;
  }
  const ls = await hc(["ls", "--json"]).catch(() => null);
  const live = (JSON.parse(ls?.stdout || "{}").terminals ?? []).filter((t) => t.state === "live" && !t.agent);
  const fg = {};
  for (const t of live) {
    const g = await hc(["get", t.address, "--json"]).catch(() => null);
    const info = g?.stdout ? JSON.parse(g.stdout) : null;
    if (info?.foreground?.pid) fg[info.foreground.pid] = { terminal: t.address, where: info.labels?.where ?? t.where ?? t.address };
  }
  for (const pid of unknown) {
    let p = pid, hit = null;
    for (let i = 0; p && i < 12 && !hit; i++) { hit = fg[p]; p = parent[p]; }
    owners.set(pid, hit);
  }
}

function checkout(cwd) {
  if (!cwd) return null;
  const m = cwd.startsWith(`${dev()}/worktrees/`) ? cwd.slice(dev().length + 11).split("/") : null;
  return m && m[1] ? `worktree ${m[1]}` : "base";
}

// One timed request to the health path, or to the root when there is none. ms is null with no answer.
async function ping(s) {
  const r = await exec("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code} %{time_total}", "-m", "2", `http://localhost:${s.port}${s.health ?? "/"}`], { timeout: 4000 }).catch(() => null);
  const [code, secs] = (r?.stdout ?? "").trim().split(" ");
  const answered = Boolean(code) && code !== "000";
  return { code, ms: answered ? Math.round(Number(secs) * 1000) : null };
}

const healthOf = (p) => (p.code === "200" ? "healthy" : `health ${p.ms !== null ? p.code : "no answer"}`);

// Seconds each process has run, from ps etime ([[dd-]hh:]mm:ss).
async function uptimes(pids) {
  if (!pids.length) return {};
  const r = await exec("ps", ["-o", "pid=,etime=", "-p", pids.join(",")], { timeout: 4000 }).catch(() => null);
  const out = {};
  for (const line of (r?.stdout ?? "").trim().split("\n")) {
    const [pid, etime] = line.trim().split(/\s+/);
    if (!etime) continue;
    const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
    const parts = rest.split(":").map(Number);
    while (parts.length < 3) parts.unshift(0);
    out[pid] = Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return out;
}

// One snapshot for every server: { [id]: { up, pid, cwd, checkout, owner, health, ms, uptime, mine } }.
export async function probe() {
  const byPort = await listeners();
  const pids = [...new Set(SERVERS.map((s) => byPort[s.port]).filter(Boolean))];
  const cwd = await folders(pids);
  for (const pid of [...owners.keys()]) if (!pids.includes(pid)) owners.delete(pid);
  await resolveOwners(pids);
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

async function ensurePane(s, folder) {
  let space = serversSpace();
  if (!space) {
    run("space.new", { name: SPACE, folder: dev(), tab: s.app, focus: false });
    space = await waitFor(serversSpace, 8000, "The servers space");
    setShared("space.locked", { ...(shared("space.locked") ?? {}), [space.id]: true });
  }
  let tab = space.tabs.find((t) => t.name === s.app);
  if (!tab) {
    run("tab.new", { name: s.app, space: space.id, folder, focus: false });
    tab = await waitFor(() => serversSpace()?.tabs.find((t) => t.name === s.app), 8000, `The ${s.app} tab`);
  }
  const inTab = () => panes().filter((p) => p.tab === tab.id && p.terminal);
  await waitFor(() => inTab().length > 0, 8000, `A terminal in the ${s.app} tab`);
  if (!inTab().some((p) => p.name === s.id)) {
    let target = inTab().find((p) => !p.name);
    if (!target) {
      const before = new Set(inTab().map((p) => p.pane));
      run("pane.split", { direction: "right", pane: inTab()[0].pane });
      target = await waitFor(() => inTab().find((p) => !before.has(p.pane)), 8000, `A new ${s.id} pane`);
    }
    run("pane.rename", { pane: target.pane, name: s.id });
  }
  return waitFor(() => inTab().find((p) => p.name === s.id), 8000, `The ${s.id} pane`);
}

async function idle(terminal) {
  const g = await hc(["get", terminal, "--json"]).catch(() => null);
  const fg = g?.stdout ? JSON.parse(g.stdout).foreground : null;
  return !fg || SHELLS.has(fg.name);
}

// --- Toolchain: looked up per machine, kept once found ---------------------------------------

const ok = async (cmd, args) => (await exec(cmd, args, { timeout: 5000 }).catch(() => null))?.code === 0;
const out = async (cmd, args) => {
  const r = await exec(cmd, args, { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
};
const versions = async (dir) => pickVersion((await out("ls", [dir]))?.split("\n") ?? []);

async function findNode() {
  if ((await out("node", ["-v"]))?.startsWith(`v${NODE_MAJOR}.`)) return "";
  const dirs = nodeDirs({
    home: home(),
    brewPrefix: await out("brew", ["--prefix", `node@${NODE_MAJOR}`]),
    nvm: await versions(`${home()}/.nvm/versions/node`),
    fnm: await versions(`${home()}/.local/share/fnm/node-versions`),
  });
  for (const d of dirs) if (await ok("test", ["-x", `${d}/node`])) return d;
  throw new Error(`Node ${NODE_MAJOR} not found: brew install node@${NODE_MAJOR}, or nvm install ${NODE_MAJOR}`);
}

async function findDotnet() {
  const own = `${home()}/.dotnet`;
  if (await ok("test", ["-x", `${own}/dotnet`])) return own;
  if (await out("which", ["dotnet"])) return "";
  throw new Error("dotnet not found: install the .NET SDK (dotnet-install.sh puts it in ~/.dotnet)");
}

const found = {};
async function tools(s) {
  if (s.node) found.node ??= await findNode();
  if (s.dotnet) found.dotnet ??= await findDotnet();
  return found;
}

// A fresh clone has no node_modules, and npm start then fails with "ng: command not found".
async function installStep(s, folder) {
  if (!s.node || (await ok("test", ["-d", `${folder}/node_modules`]))) return null;
  return (await ok("test", ["-f", `${folder}/package-lock.json`])) ? "npm ci" : "npm install";
}

export const folderFor = (s, checkoutPath) => (s.sub ? `${checkoutPath}/${s.sub}` : checkoutPath);

// Types the start command into the server's pane. Throws with a message for the row.
export async function start(s, checkoutPath, status) {
  if (status?.up) throw new Error(`port ${s.port} is already taken by pid ${status.pid}`);
  const folder = folderFor(s, checkoutPath);
  const pane = await ensurePane(s, folder);
  if (!(await idle(pane.terminal))) throw new Error(`pane ${s.id} is busy; stop what runs there first`);
  const r = await hc(["send", pane.terminal, command(s, folder, await tools(s), await installStep(s, folder))]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "hc send failed");
  return pane.terminal;
}

export async function stop(s) {
  const pane = ownPane(s);
  if (!pane) throw new Error("only servers started from this panel can be stopped here");
  await hc(["interrupt", pane.terminal]);
}

// Stop, wait up to 20 s for the port to free, then start again in the same pane.
export async function restart(s, checkoutPath) {
  await stop(s);
  const end = Date.now() + 20000;
  while ((await listeners())[s.port]) {
    if (Date.now() > end) throw new Error(`port ${s.port} did not free after Stop`);
    await pause(500);
  }
  owners.clear();
  return start(s, checkoutPath, null);
}

// --- Links ----------------------------------------------------------------------------------

export async function openInChrome(s) {
  const r = await exec("open", ["-a", "Google Chrome", url(s)]).catch(() => null);
  if (!r || r.code !== 0) await exec("open", [url(s)]);
}
