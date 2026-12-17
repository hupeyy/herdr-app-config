// CI progress: pure logic, no herdr import, so node tests can load it.
// One GitHub search returns every open PR of mine in the org with its last commit's checks.

export const POLL_MS = 60_000;

export const QUERY = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 50) {
    nodes { ... on PullRequest {
      number title url isDraft updatedAt repository { name }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { workflow { name } } } }
        ... on StatusContext { context state targetUrl createdAt }
      } } } } } }
    } }
  }
}`;

export const searchFor = (org) => `is:pr is:open author:@me org:${org}`;

// Worst first: the PR's state is the first of these that any current check has.
export const STATES = ["failed", "timed_out", "cancelled", "running", "queued", "passed", "skipped"];

export const LABELS = {
  failed: "Failed", timed_out: "Timed out", cancelled: "Cancelled", running: "Running",
  queued: "Queued", passed: "Passed", skipped: "Skipped", none: "No checks",
};

const RUN_CONCLUSION = {
  SUCCESS: "passed", FAILURE: "failed", STARTUP_FAILURE: "failed", ACTION_REQUIRED: "failed",
  TIMED_OUT: "timed_out", CANCELLED: "cancelled", SKIPPED: "skipped", NEUTRAL: "skipped", STALE: "cancelled",
};
const STATUS_STATE = { SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "queued" };

export function checkOf(node) {
  if (node.__typename === "StatusContext") {
    return { workflow: "", name: node.context, state: STATUS_STATE[node.state] ?? "queued", url: node.targetUrl, at: node.createdAt };
  }
  const state = node.status === "IN_PROGRESS" ? "running"
    : node.status !== "COMPLETED" ? "queued"
    : RUN_CONCLUSION[node.conclusion] ?? "failed";
  return {
    workflow: node.checkSuite?.workflowRun?.workflow?.name ?? "", name: node.name, state,
    url: node.detailsUrl, at: node.startedAt ?? node.completedAt,
  };
}

// A re-run or a newer push to the same check leaves the old one in the list (often cancelled).
// The newest per workflow and name decides; the older ones are counted as superseded.
export function latestChecks(checks) {
  const byKey = new Map();
  let superseded = 0;
  for (const c of checks) {
    const key = `${c.workflow}\u0000${c.name}`;
    const old = byKey.get(key);
    if (old) superseded++;
    if (!old || (c.at ?? "") > (old.at ?? "")) byKey.set(key, c);
  }
  return { checks: [...byKey.values()], superseded };
}

export const rank = (state) => { const i = STATES.indexOf(state); return i < 0 ? STATES.length : i; };

export function overall(checks) {
  if (!checks.length) return "none";
  return checks.reduce((worst, c) => (rank(c.state) < rank(worst) ? c.state : worst), "skipped");
}

export function countBy(checks) {
  const counts = {};
  for (const c of checks) counts[c.state] = (counts[c.state] ?? 0) + 1;
  return counts;
}

export function parse(json) {
  const nodes = json?.data?.search?.nodes ?? [];
  const prs = nodes.filter((n) => n?.url).map((n) => {
    const commit = n.commits?.nodes?.[0]?.commit;
    const raw = (commit?.statusCheckRollup?.contexts?.nodes ?? []).map(checkOf);
    const { checks, superseded } = latestChecks(raw);
    checks.sort((a, b) => rank(a.state) - rank(b.state) || a.workflow.localeCompare(b.workflow) || a.name.localeCompare(b.name));
    return {
      repo: n.repository?.name ?? "", number: n.number, title: n.title, url: n.url, draft: n.isDraft,
      updatedAt: n.updatedAt, sha: commit?.oid?.slice(0, 7) ?? "",
      state: overall(checks), counts: countBy(checks), checks, superseded,
    };
  });
  prs.sort((a, b) => rank(a.state) - rank(b.state) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return prs;
}

// The button's badge: how many PRs need a look (failed, timed out, cancelled), and how many still run.
export function summary(prs) {
  const bad = prs.filter((p) => ["failed", "timed_out", "cancelled"].includes(p.state)).length;
  const busy = prs.filter((p) => ["running", "queued"].includes(p.state)).length;
  return { bad, busy, total: prs.length };
}

export function age(iso, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}
