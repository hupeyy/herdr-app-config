// Where each machine keeps Node 24 and .NET, and the start command for the shell in the server's pane.
// No herdr import, so test/toolchain.test.mjs runs it with plain node. os is "macos" | "linux" | "windows".

export const NODE_MAJOR = 24;

export const exe = (os, name) => (os === "windows" ? `${name}.exe` : name);

// Highest vMAJOR.x.y among version folder names (nvm, fnm), or null.
export function pickVersion(names, major = NODE_MAJOR) {
  const parse = (n) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(n)?.slice(1).map(Number);
  const hits = names.map((n) => [n, parse(n)]).filter(([, v]) => v && v[0] === major);
  hits.sort((a, b) => b[1][1] - a[1][1] || b[1][2] - a[1][2]);
  return hits[0]?.[0] ?? null;
}

// Node bin folders at fixed places, most specific first.
export function fixedNodeDirs(os, brewPrefix) {
  if (os === "windows") return ["C:/Program Files/nodejs"];
  return [brewPrefix && `${brewPrefix}/bin`, `/opt/homebrew/opt/node@${NODE_MAJOR}/bin`, `/usr/local/opt/node@${NODE_MAJOR}/bin`]
    .filter(Boolean);
}

// Version managers: a folder of vX.Y.Z folders, and where node sits inside one.
export function versionRoots(os, home) {
  if (os === "windows") {
    return [
      { root: `${home}/AppData/Roaming/nvm`, bin: "" },
      { root: `${home}/AppData/Roaming/fnm/node-versions`, bin: "/installation" },
    ];
  }
  return [
    { root: `${home}/.nvm/versions/node`, bin: "/bin" },
    { root: `${home}/.local/share/fnm/node-versions`, bin: "/installation/bin" },
    { root: `${home}/Library/Application Support/fnm/node-versions`, bin: "/installation/bin" },
  ];
}

export function dotnetDirs(os, home) {
  return os === "windows" ? [`${home}/.dotnet`, `${home}/AppData/Local/Microsoft/dotnet`] : [`${home}/.dotnet`];
}

// s.env values: a string, or { file } (relative to home) whose text is the value.
// tools.node / tools.dotnet: a folder to put first on PATH, or "" when PATH already has the right one.
export function varsFor(s, tools, home) {
  const vars = [];
  if (s.node && tools.node) vars.push({ name: "PATH", prepend: tools.node });
  if (s.dotnet && tools.dotnet) vars.push({ name: "PATH", prepend: tools.dotnet }, { name: "DOTNET_ROOT", value: tools.dotnet, path: true });
  for (const [name, v] of Object.entries(s.env ?? {})) {
    vars.push(typeof v === "string" ? { name, value: v } : { name, file: `${home}/${v.file}` });
  }
  return vars;
}

const win = (p) => p.replace(/\//g, "\\");
const sq = (p) => `'${p.replace(/'/g, "'\\''")}'`;
const pq = (p) => `'${p.replace(/'/g, "''")}'`;

function posix(folder, vars, steps) {
  const set = vars.map((v) => (v.prepend ? `PATH=${sq(v.prepend)}:"$PATH"` : v.file ? `${v.name}="$(cat ${sq(v.file)})"` : `${v.name}=${sq(v.value)}`));
  const run = (cmd) => (set.length ? `env ${set.join(" ")} ${cmd}` : cmd);
  return [`cd ${sq(folder)}`, ...steps.map(run)].join(" && ");
}

// PowerShell binds a bare -- itself when npm is npm.ps1, so npm never sees it: quote it.
function pwsh(folder, vars, steps) {
  const set = vars.map((v) => (v.prepend ? `$env:PATH = ${pq(`${win(v.prepend)};`)} + $env:PATH`
    : v.file ? `$env:${v.name} = (Get-Content -Raw -ErrorAction Stop -LiteralPath ${pq(win(v.file))}).Trim()`
      : `$env:${v.name} = ${pq(v.path ? win(v.value) : v.value)}`));
  const cmds = steps.map((c) => c.replace(/ -- /g, " '--' "));
  const chain = cmds.reduceRight((rest, c) => (rest ? `${c}; if ($?) { ${rest} }` : c), "");
  return [`Set-Location -ErrorAction Stop -LiteralPath ${pq(win(folder))}`, ...set, chain].join("; ");
}

function cmd(folder, vars, steps) {
  const set = vars.map((v) => (v.prepend ? `set "PATH=${win(v.prepend)};%PATH%"` : v.file ? `set /p ${v.name}=<"${win(v.file)}"` : `set "${v.name}=${v.path ? win(v.value) : v.value}"`));
  return [`cd /d "${win(folder)}"`, ...set, ...steps].join(" && ");
}

const BUILDERS = { posix, pwsh, cmd };

// kind: "posix" | "pwsh" | "cmd". install: null, "npm ci" or "npm install", run before the server.
export function command(kind, s, folder, { tools, install = null, home }) {
  return BUILDERS[kind](folder, varsFor(s, tools, home), [install, s.cmd].filter(Boolean));
}
