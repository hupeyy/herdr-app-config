import assert from "node:assert/strict";
import { fold, inRoot, openByRoot, rootOf } from "../store.js";
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };
const log = (...evs) => evs.map((e) => JSON.stringify({ at: "2026-12-16T10:00:00Z", decision: "d", context: "c", ...e })).join("\n");
const text = log(
  { ev: "add", id: "D-1", asker: { name: "old", terminal: "t1", space: "RIPPLE-1" } },
  { ev: "add", id: "D-2", asker: { name: "dev", terminal: "t2", space: "RPT-2", root: "r-dev" } },
  { ev: "add", id: "D-3", asker: { name: "me", terminal: "t3", space: "blog", root: "r-p" } },
  { ev: "add", id: "D-4", asker: { name: "me", terminal: "t3", space: "blog", root: "r-p" } },
  { ev: "answer", id: "D-4", answer: "yes" },
);
const records = fold(text);

t("fold keeps the asker's root", () => {
  assert.equal(records.find((r) => r.id === "D-3").asker.root, "r-p");
});
t("a decision recorded before workspaces belongs to dev", () => {
  assert.equal(rootOf(records.find((r) => r.id === "D-1")), "r-dev");
  assert.equal(rootOf({ asker: null }), "r-dev");
});
t("each workspace sees only its own decisions", () => {
  assert.deepEqual(inRoot(records, "r-dev").map((r) => r.id), ["D-1", "D-2"]);
  assert.deepEqual(inRoot(records, "r-p").map((r) => r.id), ["D-3", "D-4"]);
  assert.deepEqual(inRoot(records, "r-new").map((r) => r.id), []);
});
t("no workspace on screen yet shows dev's", () => {
  assert.deepEqual(inRoot(records, null).map((r) => r.id), ["D-1", "D-2"]);
});
t("open counts per workspace leave answered ones out", () => {
  assert.deepEqual(openByRoot(records), { "r-dev": 2, "r-p": 1 });
});
console.log(`${n} passed`);
