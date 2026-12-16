// Parsers for each OS's process and port tools, used by servers.js.
// No herdr import, so test/platform.test.mjs runs it with plain node.

const lines = (text) => (text ?? "").split(/\r?\n/);

// Program name as a terminal reports it ("-zsh", "pwsh.exe") -> "posix" | "pwsh" | "cmd" | null (not a shell).
export function shellKind(name) {
  const n = (name ?? "").toLowerCase().replace(/^-/, "").replace(/\.exe$/, "");
  if (n === "pwsh" || n === "powershell") return "pwsh";
  if (n === "cmd") return "cmd";
  return ["zsh", "bash", "sh", "fish", "dash", "ksh"].includes(n) ? "posix" : null;
}

// lsof -nP -iTCP -sTCP:LISTEN -Fpn -> { port: pid }, first listener per port.
export function parseLsofListen(text) {
  const byPort = {};
  let pid = null;
  for (const line of lines(text)) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") {
      const m = /:(\d+)$/.exec(line);
      if (m && !(m[1] in byPort)) byPort[m[1]] = pid;
    }
  }
  return byPort;
}

// ss -Hltnp (Linux): LISTEN 0 511 *:4200 *:* users:(("node",pid=1234,fd=20))
export function parseSs(text) {
  const byPort = {};
  for (const line of lines(text)) {
    const port = /:(\d+)$/.exec(line.trim().split(/\s+/)[3] ?? "")?.[1];
    const pid = /pid=(\d+)/.exec(line)?.[1];
    if (port && pid && !(port in byPort)) byPort[port] = Number(pid);
  }
  return byPort;
}

// netstat -ano (Windows): "  TCP    0.0.0.0:4200    0.0.0.0:0    LISTENING    1234"
export function parseNetstat(text) {
  const byPort = {};
  for (const line of lines(text)) {
    const f = line.trim().split(/\s+/);
    if (f[0] !== "TCP" || f[3] !== "LISTENING") continue;
    const port = /:(\d+)$/.exec(f[1])?.[1];
    if (port && !(port in byPort)) byPort[port] = Number(f[4]);
  }
  return byPort;
}

// lsof -a -d cwd -Fpn -p ... -> { pid: folder }
export function parseLsofCwd(text) {
  const out = {};
  let pid = null;
  for (const line of lines(text)) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid) out[pid] = line.slice(1);
  }
  return out;
}

// ps -A -o pid=,ppid= -> { pid: ppid }
export function parsePsParents(text) {
  const parent = {};
  for (const line of lines(text)) {
    const [a, b] = line.trim().split(/\s+/).map(Number);
    if (a) parent[a] = b;
  }
  return parent;
}

// ps -o pid=,etime= -> { pid: seconds }, etime as [[dd-]hh:]mm:ss
export function parseEtime(text) {
  const out = {};
  for (const line of lines(text)) {
    const [pid, etime] = line.trim().split(/\s+/);
    if (!etime) continue;
    const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
    const parts = rest.split(":").map(Number);
    while (parts.length < 3) parts.unshift(0);
    out[pid] = Number(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return out;
}

// The PowerShell line WIN_PROCS prints "pid ppid seconds" per process -> { parent, uptime }.
export const WIN_PROCS = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, "
  + "$(if ($_.CreationDate) { [int]((Get-Date) - $_.CreationDate).TotalSeconds } else { 0 }) }";
export function parseWinProcs(text) {
  const parent = {};
  const uptime = {};
  for (const line of lines(text)) {
    const [pid, ppid, secs] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    parent[pid] = ppid;
    uptime[pid] = secs;
  }
  return { parent, uptime };
}
