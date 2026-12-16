import assert from "node:assert/strict";
import { DEFAULTS, DEFAULT_OWNER, activeRoot, integrationsFor, keyFor, ownerFor, scoped } from "../workspace.js";

const dev = { id: "r-dev", name: "dev" };
const personal = { id: "r-p", name: "personal", ghOwner: "hupeyy", integrations: { github: true, jira: false, linear: false } };
const roots = [dev, personal];
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("a root without settings follows the global switches", () => {
  assert.equal(scoped(dev), false);
  assert.deepEqual(integrationsFor(dev, { jira: true }), { ...DEFAULTS, jira: true });
  assert.deepEqual(integrationsFor(dev, undefined), DEFAULTS);
});
t("a root with settings ignores the global switches", () => {
  assert.deepEqual(integrationsFor(personal, { linear: true, jira: true }), { github: true, jira: false, linear: false });
});
t("a partial settings object is filled from the defaults", () => {
  assert.deepEqual(integrationsFor({ integrations: { linear: false } }, { jira: true }), { github: true, jira: false, linear: false });
});
t("no root at all uses the global switches", () => {
  assert.deepEqual(integrationsFor(null, { linear: false }), { ...DEFAULTS, linear: false });
});
t("owner: the root's own, else the default", () => {
  assert.equal(ownerFor(personal), "hupeyy");
  assert.equal(ownerFor(dev), DEFAULT_OWNER);
  assert.equal(ownerFor({ ghOwner: "  " }), DEFAULT_OWNER);
  assert.equal(ownerFor(null), DEFAULT_OWNER);
});
t("activeRoot finds the root on screen", () => {
  assert.equal(activeRoot(roots, "r-p"), personal);
  assert.equal(activeRoot(roots, "nope"), null);
  assert.equal(activeRoot(undefined, "r-dev"), null);
});
t("snapshot keys differ per root and stay the base without one", () => {
  assert.equal(keyFor("tasks.snapshot", "r-dev"), "tasks.snapshot@r-dev");
  assert.notEqual(keyFor("tasks.snapshot", "r-dev"), keyFor("tasks.snapshot", "r-p"));
  assert.equal(keyFor("tasks.snapshot", null), "tasks.snapshot");
});
console.log(`${n} passed`);
