import assert from "node:assert/strict";
import { openDecisions, waitingReviews, countBy, countFor, rootOf } from "../scope.js";
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };
const log = (...evs) => evs.map((e) => JSON.stringify(e)).join("\n");

t("an asker without a root belongs to dev", () => {
  assert.equal(rootOf(undefined), "r-dev");
  assert.equal(rootOf({ name: "Eevee" }), "r-dev");
  assert.equal(rootOf({ name: "Eevee", root: "r-p" }), "r-p");
});
t("open decisions count per root; answered and withdrawn ones drop", () => {
  const text = log(
    { ev: "add", id: "D-1", asker: { name: "a" } },
    { ev: "add", id: "D-2", asker: { name: "b", root: "r-p" } },
    { ev: "add", id: "D-3", asker: { name: "c", root: "r-p" } },
    { ev: "add", id: "D-4", asker: { name: "d", root: "r-p" } },
    { ev: "answer", id: "D-3" },
    { ev: "answer", id: "D-4", more: true },
    { ev: "add", id: "D-5", asker: { root: "r-dev" } },
    { ev: "withdraw", id: "D-5" },
  );
  assert.deepEqual(openDecisions(text), { "r-dev": 1, "r-p": 2 });
});
t("a reopened decision keeps its root", () => {
  const text = log({ ev: "add", id: "D-1", asker: { root: "r-p" } }, { ev: "answer", id: "D-1" }, { ev: "reopen", id: "D-1" });
  assert.deepEqual(openDecisions(text), { "r-p": 1 });
});
t("bad lines and an empty log count nothing", () => {
  assert.deepEqual(openDecisions("not json\n\n"), {});
  assert.deepEqual(openDecisions(null), {});
});
t("pending reviews count per root", () => {
  const text = log(
    { ev: "add", id: "R-1" },
    { ev: "add", id: "R-2", asker: { root: "r-p" } },
    { ev: "approve", id: "R-2" },
    { ev: "undo", id: "R-2" },
    { ev: "add", id: "R-3", asker: { root: "r-p" } },
    { ev: "reject", id: "R-3" },
  );
  assert.deepEqual(waitingReviews(text), { "r-dev": 1, "r-p": 1 });
});
t("countFor reads the workspace on screen, dev when none", () => {
  assert.equal(countFor({ "r-dev": 3, "r-p": 1 }, "r-p"), 1);
  assert.equal(countFor({ "r-dev": 3 }, "r-p"), 0);
  assert.equal(countFor({ "r-dev": 3 }, null), 3);
  assert.equal(countFor(undefined, "r-p"), 0);
  assert.deepEqual(countBy(["a", "b", "a"]), { a: 2, b: 1 });
});
console.log(`${n} passed`);
