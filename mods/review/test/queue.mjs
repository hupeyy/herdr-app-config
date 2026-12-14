import assert from "node:assert/strict";
import { pending, total } from "../queue.js";

const log = (...events) => events.map((e) => JSON.stringify(e)).join("\n");

// Answered, withdrawn and broken lines drop out; the rest stay, oldest id first.
{
  const text = log(
    { ev: "add", id: "R-10", prs: [{ repo: "RP_25", number: 1459 }, { repo: "RP_25_Backend", number: 812 }], result: "clean", asker: { name: "Eevee" }, at: "2026-12-10T10:00:00Z" },
    { ev: "add", id: "R-2", prs: [{ repo: "db-refresh", number: 22 }], at: "2026-12-10T10:01:00Z" },
    { ev: "add", id: "R-3", prs: [], at: "2026-12-10T10:02:00Z" },
    { ev: "approve", id: "R-3" },
    { ev: "add", id: "R-4", prs: [], at: "2026-12-10T10:03:00Z" },
    { ev: "withdraw", id: "R-4" },
  ) + "\n{\"ev\":\"add\",\"id\":";
  const got = pending(text);
  assert.deepEqual(got.map((r) => r.id), ["R-2", "R-10"]);
  assert.equal(got[1].title, "RP_25#1459 + RP_25_Backend#812: clean");
  assert.equal(got[1].asker, "Eevee");
}

// An undo puts an answered item back in the queue; a withdrawn one stays out.
{
  const text = log(
    { ev: "add", id: "P-1", ticket: "RPT-1", note: "after.png" },
    { ev: "reject", id: "P-1", note: "crop" },
    { ev: "undo", id: "P-1" },
    { ev: "add", id: "P-2", ticket: "RPT-2" },
    { ev: "withdraw", id: "P-2" },
    { ev: "undo", id: "P-2" },
    { ev: "approve", id: "P-9" },
  );
  assert.deepEqual(pending(text).map((r) => [r.id, r.title]), [["P-1", "RPT-1: after.png"]]);
}

// The button's number is the sum of every queue.
assert.deepEqual(pending(null), []);
assert.equal(total({ reviews: [1, 2], proofs: [3] }), 3);
assert.equal(total({}), 0);
assert.equal(total({ reviews: [1], tickets: [2, 3] }), 3, "ticket drafts count toward the sum");

console.log("queue tests passed");
