import assert from "node:assert/strict";
import { approvalSlots, approvalSummary, reviewOfPage } from "../approvals.js";

const pr = (reviewers, author = "hupey") => ({ author, reviewers: reviewers.map(([who, state]) => ({ who, state })) });
const states = (p, one) => approvalSlots(p, one).map((s) => s.state).join(",");
const sum = (p, one) => approvalSummary(approvalSlots(p, one));

assert.equal(states(pr([])), "waiting,waiting");
assert.equal(sum(pr([])).word, "0 of 2");
assert.equal(states(pr([["BryanLe80", "APPROVED"]])), "approved,waiting");
assert.equal(sum(pr([["BryanLe80", "APPROVED"]])).verdict, "waiting");
assert.equal(states(pr([["chasereyn", "APPROVED"]])), "waiting,approved");
assert.deepEqual(sum(pr([["BryanLe80", "APPROVED"], ["chasereyn", "APPROVED"]])), { approved: 2, needed: 2, verdict: "ready", word: "2 of 2" });
assert.equal(sum(pr([["BryanLe80", "APPROVED"], ["chasereyn", "CHANGES_REQUESTED"]])).verdict, "changes");
assert.equal(states(pr([["BryanLe80", "COMMENTED"]])), "waiting,waiting");
// One is enough: the empty arc is waived, and one approval makes it ready.
assert.equal(states(pr([["BryanLe80", "APPROVED"]]), true), "approved,waived");
assert.equal(sum(pr([["BryanLe80", "APPROVED"]]), true).word, "1 of 1");
assert.equal(sum(pr([["BryanLe80", "APPROVED"]]), true).verdict, "ready");
assert.equal(states(pr([]), true), "waiting,waived");
// It never outweighs a changes request.
assert.equal(sum(pr([["BryanLe80", "APPROVED"], ["chasereyn", "CHANGES_REQUESTED"]]), true).verdict, "changes");
// Bryan's own PR: Chase holds the first arc, another reviewer with a verdict the second.
assert.deepEqual(approvalSlots(pr([["chasereyn", "APPROVED"], ["hupey", "APPROVED"]], "BryanLe80")).map((s) => s.who), ["chasereyn", "hupey"]);
assert.equal(states(pr([["chasereyn", "APPROVED"]], "BryanLe80")), "approved,waiting");
// Asked again after approving (RP_25_Backend#1824): the old approval no longer counts.
const asked = (p, ...who) => ({ ...p, askedAgain: who.map((w) => ({ who: w })) });
const pr1824 = asked(pr([["BryanLe80", "APPROVED"], ["chasereyn", "APPROVED"]]), "chasereyn");
assert.equal(states(pr1824), "approved,waiting");
assert.equal(sum(pr1824).verdict, "waiting");
assert.equal(sum(pr1824, true).verdict, "ready");
// Asked again after asking for changes: still blocking, never waived.
assert.equal(states(asked(pr([["BryanLe80", "APPROVED"], ["chasereyn", "CHANGES_REQUESTED"]]), "chasereyn"), true), "approved,changes");
console.log("approvals: ok");
// The PR page's Actions menu (island-highgate#116): two approvals in latestReviews make it ready.
const page = (reviews, requested = []) => ({ ...reviewOfPage({ author: { login: "hupeyy" },
  latestReviews: reviews.map(([login, state]) => ({ author: { login }, state })), reviewRequests: requested.map((login) => ({ login })) }) });
assert.equal(sum(page([["chasereyn", "APPROVED"], ["BryanLe80", "APPROVED"]])).word, "2 of 2");
assert.equal(sum(page([["chasereyn", "APPROVED"], ["BryanLe80", "APPROVED"]], ["chasereyn"])).word, "1 of 2");
console.log("approvals page: ok");
