// Where each machine keeps Node 24 and .NET, and the start command built from what was found.
// No herdr import, so test/toolchain.test.mjs runs it with plain node.

export const NODE_MAJOR = 24;

// Highest vMAJOR.x.y among version folder names (nvm, fnm), or null.
export function pickVersion(names, major = NODE_MAJOR) {
  const parse = (n) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(n)?.slice(1).map(Number);
  const hits = names.map((n) => [n, parse(n)]).filter(([, v]) => v && v[0] === major);
  hits.sort((a, b) => b[1][1] - a[1][1] || b[1][2] - a[1][2]);
  return hits[0]?.[0] ?? null;
}

// Node bin folders to try, most specific first.
export function nodeDirs({ home, brewPrefix, nvm, fnm }) {
  return [
    brewPrefix && `${brewPrefix}/bin`,
    `/opt/homebrew/opt/node@${NODE_MAJOR}/bin`,
    `/usr/local/opt/node@${NODE_MAJOR}/bin`,
    nvm && `${home}/.nvm/versions/node/${nvm}/bin`,
    fnm && `${home}/.local/share/fnm/node-versions/${fnm}/installation/bin`,
  ].filter(Boolean);
}

// tools.node / tools.dotnet: a folder to put first on PATH, or "" when PATH already has the right one.
export function envFor(s, tools) {
  const env = [];
  if (s.node && tools.node) env.push(`PATH=${tools.node}:$PATH`);
  if (s.dotnet && tools.dotnet) env.push(`PATH=${tools.dotnet}:$PATH`, `DOTNET_ROOT=${tools.dotnet}`);
  return [...env, ...(s.env ?? [])];
}

const quote = (p) => `'${p.replace(/'/g, "'\\''")}'`;

// install: null, "npm ci" or "npm install", run before the server when node_modules is missing.
export function command(s, folder, tools, install = null) {
  const env = envFor(s, tools);
  const run = (cmd) => (env.length ? `env ${env.join(" ")} ${cmd}` : cmd);
  return [`cd ${quote(folder)}`, install && run(install), run(s.cmd)].filter(Boolean).join(" && ");
}
