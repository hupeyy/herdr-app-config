// The two-approval merge rule (2026-12-10): a PR merges with approvals from both reviewers below,
// unless Alex marked it "one approval is enough". One approval never outweighs a changes request.
export const REVIEWERS = ["BryanLe80", "chasereyn"];

// Two slots, one per arc of the ring: the named reviewers (not the PR's author), then anyone else
// who left a verdict. state: approved | changes | waiting | waived (a slot one-is-enough skips).
export function approvalSlots(pr, oneIsEnough) {
  const reviewers = (pr.reviewers ?? []).filter((r) => r.who !== pr.author);
  // A re-review request after an approval resets it (GitHub keeps counting it). A changes request stays.
  const askedAgain = new Set((pr.askedAgain ?? []).map((a) => a.who));
  const verdictOf = (who) => {
    const state = reviewers.find((r) => r.who === who)?.state;
    return state === "APPROVED" && askedAgain.has(who) ? null : state;
  };
  const named = REVIEWERS.filter((who) => who !== pr.author);
  const others = reviewers.filter((r) => !named.includes(r.who) && ["APPROVED", "CHANGES_REQUESTED"].includes(r.state)).map((r) => r.who);
  const who = [...named, ...others].slice(0, 2);
  const slots = who.map((w) => ({ who: w, state: { APPROVED: "approved", CHANGES_REQUESTED: "changes" }[verdictOf(w)] ?? "waiting" }));
  while (slots.length < 2) slots.push({ who: null, state: "waiting" });
  if (oneIsEnough && slots.some((s) => s.state !== "waiting")) {
    return slots.map((s) => (s.state === "waiting" ? { ...s, state: "waived" } : s));
  }
  if (oneIsEnough) return [slots[0], { ...slots[1], state: "waived" }];
  return slots;
}

// The ring's summary: approvals so far, how many the PR needs, and the verdict in its middle.
export function approvalSummary(slots) {
  const approved = slots.filter((s) => s.state === "approved").length;
  const needed = slots.filter((s) => s.state !== "waived").length;
  const verdict = slots.some((s) => s.state === "changes") ? "changes" : approved >= needed ? "ready" : "waiting";
  const word = verdict === "changes" ? "changes" : `${approved} of ${needed}`;
  return { approved, needed, verdict, word };
}

// The PR page's data (latestReviews, reviewRequests) as the fields approvalSlots reads. A reviewer
// asked again is still in reviewRequests, so their old approval no longer counts.
export function reviewOfPage(pr) {
  const author = pr.author?.login ?? "";
  const reviewers = (pr.latestReviews ?? []).map((r) => ({ who: r.author?.login, state: r.state })).filter((r) => r.who);
  const asked = new Set((pr.reviewRequests ?? []).map((r) => r.login).filter(Boolean));
  return { author, reviewers, askedAgain: reviewers.filter((r) => asked.has(r.who)).map((r) => ({ who: r.who })) };
}
