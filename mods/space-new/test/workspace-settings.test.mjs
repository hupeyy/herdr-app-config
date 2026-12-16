import assert from "node:assert/strict";
import { initialSettings, settingsPatch, validOwner } from "../workspace-settings.js";
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("a root without settings starts from the global switches", () => {
  const s = initialSettings({ id: "r-dev" }, { jira: true });
  assert.deepEqual(s, { scoped: false, integrations: { github: true, jira: true, linear: true }, owner: "" });
});
t("a root with settings starts from its own", () => {
  const s = initialSettings({ integrations: { linear: false }, ghOwner: "hupeyy" }, { jira: true });
  assert.deepEqual(s, { scoped: true, integrations: { github: true, jira: false, linear: false }, owner: "hupeyy" });
});
t("saving an untouched root without settings keeps it global", () => {
  assert.deepEqual(settingsPatch({ ...initialSettings({}, {}), touched: false }), {});
});
t("touching a switch gives the root its own settings", () => {
  const p = settingsPatch({ scoped: false, touched: true, integrations: { github: true, jira: false, linear: false }, owner: " hupeyy " });
  assert.deepEqual(p, { integrations: { github: true, jira: false, linear: false }, ghOwner: "hupeyy" });
});
t("a scoped root keeps its settings on save, an empty owner clears it", () => {
  const p = settingsPatch({ scoped: true, touched: false, integrations: { linear: false }, owner: "" });
  assert.deepEqual(p.integrations, { github: true, jira: false, linear: false });
  assert.ok("ghOwner" in p && p.ghOwner === undefined);
});
t("owner names follow GitHub's rules", () => {
  for (const ok of ["", "hupeyy", "ripplepoint", "a-b", "A1"]) assert.ok(validOwner(ok), ok);
  for (const bad of ["-a", "a-", "a--b", "a b", "a/b", "x".repeat(40)]) assert.ok(!validOwner(bad), bad);
});
console.log(`${n} passed`);
