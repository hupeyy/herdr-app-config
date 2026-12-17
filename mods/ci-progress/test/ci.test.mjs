import assert from "node:assert/strict";
import { checkOf, latestChecks, overall, parse, summary } from "../ci.js";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };
const run = (name, status, conclusion, startedAt = "2026-12-17T10:00:00Z", workflow = "CI") =>
  ({ __typename: "CheckRun", name, status, conclusion, startedAt, checkSuite: { workflowRun: { workflow: { name: workflow } } } });
const pr = (number, nodes, extra = {}) => ({
  number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, isDraft: false,
  updatedAt: "2026-12-17T09:00:00Z", repository: { name: "r" },
  commits: { nodes: [{ commit: { oid: "abcdef123", statusCheckRollup: { contexts: { nodes } } } }] }, ...extra,
});

t("a check run maps status before conclusion", () => {
  assert.equal(checkOf(run("a", "IN_PROGRESS", "SUCCESS")).state, "running");
  assert.equal(checkOf(run("a", "QUEUED", null)).state, "queued");
  assert.equal(checkOf(run("a", "WAITING", null)).state, "queued");
});
t("cancelled and timed out stay apart from passed", () => {
  assert.equal(checkOf(run("a", "COMPLETED", "CANCELLED")).state, "cancelled");
  assert.equal(checkOf(run("a", "COMPLETED", "TIMED_OUT")).state, "timed_out");
  assert.equal(overall([checkOf(run("a", "COMPLETED", "SUCCESS")), checkOf(run("b", "COMPLETED", "CANCELLED"))]), "cancelled");
});
t("an unknown conclusion reads as failed, never as passed", () => {
  assert.equal(checkOf(run("a", "COMPLETED", "SOMETHING_NEW")).state, "failed");
});
t("a status context maps its state", () => {
  assert.equal(checkOf({ __typename: "StatusContext", context: "sonar", state: "ERROR" }).state, "failed");
  assert.equal(checkOf({ __typename: "StatusContext", context: "sonar", state: "PENDING" }).state, "running");
});
t("the newest run of a check decides; the cancelled twin is counted, not ranked", () => {
  const { checks, superseded } = latestChecks([
    checkOf(run("build", "COMPLETED", "CANCELLED", "2026-12-17T10:00:00Z")),
    checkOf(run("build", "COMPLETED", "SUCCESS", "2026-12-17T10:05:00Z")),
  ]);
  assert.equal(superseded, 1);
  assert.equal(overall(checks), "passed");
});
t("same check name in two workflows is two checks", () => {
  const { checks } = latestChecks([checkOf(run("build", "COMPLETED", "SUCCESS", undefined, "FE")), checkOf(run("build", "COMPLETED", "FAILURE", undefined, "BE"))]);
  assert.equal(checks.length, 2);
  assert.equal(overall(checks), "failed");
});
t("only skipped checks read as skipped; none reads as no checks", () => {
  assert.equal(overall([checkOf(run("a", "COMPLETED", "SKIPPED"))]), "skipped");
  assert.equal(overall([]), "none");
});
t("parse sorts worst first and counts the badge", () => {
  const prs = parse({ data: { search: { nodes: [
    pr(1, [run("a", "COMPLETED", "SUCCESS")]),
    pr(2, [run("a", "COMPLETED", "FAILURE")]),
    pr(3, [run("a", "IN_PROGRESS", null)]),
    pr(4, []),
    { },
  ] } } });
  assert.deepEqual(prs.map((p) => p.number), [2, 3, 1, 4]);
  assert.equal(prs[0].sha, "abcdef1");
  assert.deepEqual(summary(prs), { bad: 1, busy: 1, total: 4 });
});
t("parse survives an empty or error answer", () => {
  assert.deepEqual(parse(null), []);
  assert.deepEqual(parse({ errors: [{ message: "x" }] }), []);
});
console.log(`${n} passed`);
