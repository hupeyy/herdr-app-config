import assert from "node:assert/strict";
import { pending, inRoot, countByRoot, rootOf } from "../queue.js";
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };
const log = (...evs) => evs.map((e) => JSON.stringify(e)).join("\n");
const reviews = pending(log(
  { ev: "add", id: "R-1", prs: [{ repo: "RP_25", number: 1 }], asker: { name: "old" } },
  { ev: "add", id: "R-2", prs: [{ repo: "blog", number: 2 }], asker: { name: "me", root: "r-p" } },
  { ev: "add", id: "R-3", prs: [{ repo: "blog", number: 3 }], asker: { name: "me", root: "r-p" } },
  { ev: "approve", id: "R-3" },
));

t("an item keeps its asker's root; old ones are dev's", () => {
  assert.deepEqual(reviews.map((r) => [r.id, r.root]), [["R-1", "r-dev"], ["R-2", "r-p"]]);
  assert.equal(rootOf(null), "r-dev");
});
t("each workspace sees only its own items, every kind", () => {
  const tickets = [{ id: "T-1", root: "r-p" }, { id: "T-2" }];
  assert.deepEqual(inRoot({ reviews, tickets }, "r-p"), { reviews: [reviews[1]], tickets: [tickets[0]] });
  assert.deepEqual(inRoot({ reviews, tickets }, "r-dev"), { reviews: [reviews[0]], tickets: [tickets[1]] });
  assert.deepEqual(inRoot({ reviews, tickets: undefined }, null).tickets, []);
});
t("counts per workspace", () => {
  assert.deepEqual(countByRoot(reviews), { "r-dev": 1, "r-p": 1 });
  assert.deepEqual(countByRoot(undefined), {});
});
console.log(`${n} passed`);
