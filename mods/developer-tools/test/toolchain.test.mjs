import assert from "node:assert/strict";
import { pickVersion, fixedNodeDirs, versionRoots, dotnetDirs, varsFor, command } from "../toolchain.js";

assert.equal(pickVersion(["v22.1.0", "v24.2.0", "v24.10.1", "v26.0.0", ".DS_Store"]), "v24.10.1");
assert.equal(pickVersion(["v22.1.0"]), null);

assert.deepEqual(fixedNodeDirs("macos", null), ["/opt/homebrew/opt/node@24/bin", "/usr/local/opt/node@24/bin"]);
assert.equal(fixedNodeDirs("linux", "/home/linuxbrew/.linuxbrew/opt/node@24")[0], "/home/linuxbrew/.linuxbrew/opt/node@24/bin");
assert.deepEqual(fixedNodeDirs("windows", "ignored"), ["C:/Program Files/nodejs"]);
assert.equal(versionRoots("windows", "C:/Users/a")[0].root, "C:/Users/a/AppData/Roaming/nvm");
assert.equal(versionRoots("macos", "/h")[0].bin, "/bin");
assert.deepEqual(dotnetDirs("linux", "/h"), ["/h/.dotnet"]);

const web = { node: true, cmd: "npm start -- --port 4204" };
const api = { dotnet: true, env: { K: { file: ".config/k" }, X: "it's" }, cmd: "dotnet run" };
assert.deepEqual(varsFor(web, { node: "" }, "/h"), []);
assert.deepEqual(varsFor(api, { dotnet: "/h/.dotnet" }, "/h"), [
  { name: "PATH", prepend: "/h/.dotnet" }, { name: "DOTNET_ROOT", value: "/h/.dotnet", path: true },
  { name: "K", file: "/h/.config/k" }, { name: "X", value: "it's" }]);

// posix
assert.equal(command("posix", web, "/d/RP_25", { tools: { node: "/n/bin" }, install: "npm ci", home: "/h" }),
  "cd '/d/RP_25' && env PATH='/n/bin':\"$PATH\" npm ci && env PATH='/n/bin':\"$PATH\" npm start -- --port 4204");
assert.equal(command("posix", { cmd: "npm start" }, "/d/it's", { tools: {}, home: "/h" }), "cd '/d/it'\\''s' && npm start");
assert.equal(command("posix", api, "/d/api", { tools: { dotnet: "" }, home: "/h" }),
  "cd '/d/api' && env K=\"$(cat '/h/.config/k')\" X='it'\\''s' dotnet run");

// PowerShell: backslashes, '' quoting, a quoted --, and the server only after a good install.
assert.equal(command("pwsh", web, "C:/d/RP_25", { tools: { node: "C:/n" }, install: "npm ci", home: "C:/h" }),
  "Set-Location -ErrorAction Stop -LiteralPath 'C:\\d\\RP_25'; $env:PATH = 'C:\\n;' + $env:PATH; npm ci; if ($?) { npm start '--' --port 4204 }");
assert.equal(command("pwsh", api, "C:/d/api", { tools: { dotnet: "" }, home: "C:/h" }),
  "Set-Location -ErrorAction Stop -LiteralPath 'C:\\d\\api'; $env:K = (Get-Content -Raw -ErrorAction Stop -LiteralPath 'C:\\h\\.config\\k').Trim(); $env:X = 'it''s'; dotnet run");

// cmd
assert.equal(command("cmd", api, "C:/d/api", { tools: { dotnet: "C:/h/.dotnet" }, home: "C:/h" }),
  'cd /d "C:\\d\\api" && set "PATH=C:\\h\\.dotnet;%PATH%" && set "DOTNET_ROOT=C:\\h\\.dotnet" && set /p K=<"C:\\h\\.config\\k" && set "X=it\'s" && dotnet run');
// The posix line really runs: a fresh clone gets its install, then the server, with the env set.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
const h = mkdtempSync(`${tmpdir()}/tc-`);
mkdirSync(`${h}/it's dir`); mkdirSync(`${h}/.config`); writeFileSync(`${h}/.config/k`, "secret\n");
const real = { node: true, env: { K: { file: ".config/k" } }, cmd: `sh -c 'echo "start $K"'` };
const said = execFileSync("sh", ["-c", command("posix", real, `${h}/it's dir`, { tools: { node: "/x/bin" }, install: "echo install", home: h })]).toString();
assert.equal(said, "install\nstart secret\n");
console.log("toolchain tests passed");
