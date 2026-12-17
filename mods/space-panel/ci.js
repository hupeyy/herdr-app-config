// CI on the space cards: pure logic, no herdr import, so node tests can load it.
// One read-only GraphQL query asks for the PRs the cards name, each with its last commit's checks.

export const POLL_MS = 60_000;
const MAX_PRS = 40; // per query; keeps its cost at about 1 point

const FIELDS = `number title url state isDraft updatedAt repository { name }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { context state targetUrl createdAt }
  } } } } } }`;

const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/;

// The query for these PR URLs (one alias each), or null when none is a GitHub PR.
export function queryFor(urls) {
  const parts = [...new Set(urls)].map((u) => PR_URL.exec(u ?? "")).filter(Boolean).slice(0, MAX_PRS)
    .map((m, i) => `p${i}: repository(owner: ${JSON.stringify(m[1])}, name: ${JSON.stringify(m[2])}) { pullRequest(number: ${Number(m[3])}) { ${FIELDS} } }`);
  return parts.length ? `query {\n${parts.join("\n")}\n}` : null;
}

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

// url -> the PR's CI, for the PRs that are still open.
export function parseByUrl(json) {
  const nodes = Object.values(json?.data ?? {}).map((r) => r?.pullRequest).filter((n) => n?.state === "OPEN");
  return Object.fromEntries(parse(nodes).map((p) => [p.url, p]));
}

export function parse(nodes) {
  const prs = (nodes ?? []).filter((n) => n?.url).map((n) => {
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
