import assert from "node:assert/strict";
import { assignRoots, layoutsLoaded } from "../assign.js";
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };
const roots = [{ id: "r-dev", folder: "/u/dev" }, { id: "r-p", folder: "/u/personal" }];
const explicit = { s1: "r-dev", s2: "r-p" };

t("before the layouts load, picks for unlisted spaces stay", () => {
  assert.deepEqual(assignRoots({ roots, explicit, onScreen: "r-dev", spaces: [], loaded: false }), explicit);
});
t("once loaded, a closed space's pick goes", () => {
  assert.deepEqual(assignRoots({ roots, explicit, spaces: [{ id: "s2", folders: [] }], loaded: true }), { s2: "r-p" });
});
t("an explicit pick beats the root on screen", () => {
  assert.equal(assignRoots({ roots, explicit, onScreen: "r-dev", spaces: [{ id: "s2", folders: ["/u/dev"] }], loaded: true }).s2, "r-p");
});
t("a new space joins the root on screen, else its folder's root, else the first", () => {
  const spaces = [{ id: "s3", folders: ["/U/Personal/blog/"] }];
  assert.equal(assignRoots({ roots, spaces, onScreen: "r-dev", loaded: true }).s3, "r-dev");
  assert.equal(assignRoots({ roots, spaces, loaded: true }).s3, "r-p");
  assert.equal(assignRoots({ roots, spaces: [{ id: "s4", folders: ["/tmp"] }], loaded: true }).s4, "r-dev");
});
t("a pick for a removed root is dropped", () => {
  assert.deepEqual(assignRoots({ roots, explicit: { s9: "r-gone" }, spaces: [], loaded: false }), {});
});
t("layouts count as loaded only when every machine is ready", () => {
  assert.equal(layoutsLoaded([]), false);
  assert.equal(layoutsLoaded([{ layout: "ready" }, { layout: "loading" }]), false);
  assert.equal(layoutsLoaded([{ layout: "ready" }, { layout: "unavailable" }]), false);
  assert.equal(layoutsLoaded([{ layout: "ready" }, { layout: "ready" }]), true);
});
console.log(`${n} passed`);
