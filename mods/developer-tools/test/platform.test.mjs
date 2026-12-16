import assert from "node:assert/strict";
import { shellKind, parseLsofListen, parseSs, parseNetstat, parseLsofCwd, parsePsParents, parseEtime, parseWinProcs } from "../platform.js";

assert.equal(shellKind("-zsh"), "posix");
assert.equal(shellKind("pwsh.exe"), "pwsh");
assert.equal(shellKind("PowerShell.exe"), "pwsh");
assert.equal(shellKind("cmd.exe"), "cmd");
assert.equal(shellKind("node"), null);
assert.equal(shellKind(undefined), null);

assert.deepEqual(parseLsofListen("p100\nf20\nn*:4200\np200\nn127.0.0.1:5078\nn[::1]:5078\n"), { 4200: 100, 5078: 200 });
assert.deepEqual(parseSs([
  'LISTEN 0      511          *:4200          *:*    users:(("node",pid=1234,fd=20))',
  'LISTEN 0      128    [::1]:5078       [::]:*    users:(("dotnet",pid=99,fd=3))',
  "LISTEN 0      4096   127.0.0.53%lo:53   0.0.0.0:*",
].join("\n")), { 4200: 1234, 5078: 99 });
assert.deepEqual(parseNetstat([
  "Active Connections", "", "  Proto  Local Address          Foreign Address        State           PID",
  "  TCP    0.0.0.0:4200           0.0.0.0:0              LISTENING       1234",
  "  TCP    127.0.0.1:4200         127.0.0.1:50000        ESTABLISHED     1234",
  "  TCP    [::1]:5078             [::]:0                 LISTENING       88",
  "  UDP    0.0.0.0:5353           *:*                                    77",
].join("\r\n")), { 4200: 1234, 5078: 88 });

assert.deepEqual(parseLsofCwd("p1\nfcwd\nn/Users/a/dev/RP_25\n"), { 1: "/Users/a/dev/RP_25" });
assert.deepEqual(parsePsParents("  10     1\n  11    10\n"), { 10: 1, 11: 10 });
assert.deepEqual(parseEtime("  10 01:02\n  11 1-02:03:04\n"), { 10: 62, 11: 93784 });
assert.deepEqual(parseWinProcs("4 0 0\r\n1234 900 75\r\n"), { parent: { 4: 0, 1234: 900 }, uptime: { 4: 0, 1234: 75 } });

// Real output from this machine still parses.
import { execFileSync } from "node:child_process";
if (process.platform === "darwin") {
  const lsof = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]).toString();
  assert.ok(Object.values(parseLsofListen(lsof)).every((pid) => Number.isInteger(pid) && pid > 0));
  assert.ok(parsePsParents(execFileSync("ps", ["-A", "-o", "pid=,ppid="]).toString())[process.pid] === process.ppid);
}
console.log("platform tests passed");
