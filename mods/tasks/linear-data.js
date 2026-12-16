// Linear issues through Linear's GraphQL API: my teams' issues in the active cycle plus their open
// issues outside it (everyone's, like Jira; the UI filters by assignee), the teams' workflow states
// as columns, one issue in full, status moves and comments.
// The API key goes to api.linear.app only (fetch-image.mjs also sends it to uploads.linear.app).

import { exec, home, readTextFile, writeTextFile, shared, setShared, notify } from "herdr";
import { platform } from "process";
import { httpError } from "./http.js";
import { trackImages } from "./images.js";

const API = "https://api.linear.app/graphql";
// Stored like the Jira credentials (~/.config/jiratui/config.yaml): a small YAML file in ~/.config.
export const KEY_FILE = `${home()}/.config/linear/config.yaml`;
const KEYCHAIN_SERVICES = ["linear", "linear-api-key"];
const MOVES = "tasks.linearMoves";
const KEY_SAVED = "tasks.linearKeySaved";

// The key, read once per module: env LINEAR_API_KEY, then KEY_FILE, then the macOS keychain.
let apiKey = null;
async function findKey() {
  const mac = platform === "macos";
  if (mac) {
    // The app may start outside a shell, so ask an interactive zsh (it reads ~/.zshrc); the marker
    // skips anything the rc files print.
    const env = await exec("/bin/zsh", ["-ic", "printf '\\n@@LINEAR@@%s' \"$LINEAR_API_KEY\""], { timeout: 8000 }).catch(() => null);
    const fromEnv = env?.stdout?.includes("@@LINEAR@@") ? env.stdout.split("@@LINEAR@@").pop().trim() : "";
    if (fromEnv) return fromEnv;
  }
  const text = await readTextFile(KEY_FILE).catch(() => null);
  const line = text?.split(/\r?\n/).find((l) => /^\s*(linear_)?api_key\s*:/.test(l));
  const fromFile = line?.slice(line.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "");
  if (fromFile) return fromFile;
  if (mac) {
    for (const service of KEYCHAIN_SERVICES) {
      const r = await exec("security", ["find-generic-password", "-s", service, "-w"]).catch(() => null);
      if (r?.code === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  }
  return null;
}

export class NoKey extends Error {
  constructor() { super("No Linear API key"); this.noKey = true; }
}

const REFUSED = "Linear refused the API key. Check it in Linear: Settings, Security & access.";

async function post(key, query, variables) {
  const response = await fetch(API, {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const text = await response.text();
  let result = null;
  try { result = JSON.parse(text); } catch {}
  const errors = result?.errors ?? [];
  if (response.status === 401 || errors.some((e) => /authenticat/i.test(`${e.extensions?.type ?? ""} ${e.message ?? ""}`))) {
    const error = new Error(REFUSED);
    error.refused = true;
    throw error;
  }
  if (!response.ok || errors.length) {
    throw httpError(response.status, text, errors.map((e) => e.message).join("; "));
  }
  return result.data;
}

// With no key anywhere, look again at most every 5 minutes (each look starts a shell). A key saved
// by any copy of the mod (shared KEY_SAVED) is read again at once. Parallel calls share one look.
let lookedAt = 0;
let looking = null;
export async function linear(query, variables) {
  if ((shared(KEY_SAVED) ?? 0) > lookedAt || (!apiKey && Date.now() - lookedAt > 300000)) {
    lookedAt = Date.now();
    looking = findKey().then((key) => { apiKey = key; });
  }
  await looking;
  if (!apiKey) throw new NoKey();
  try {
    return await post(apiKey, query, variables);
  } catch (e) {
    if (e.refused) apiKey = null;
    throw e;
  }
}

// Checks a pasted key with one viewer call, then writes it to KEY_FILE (owner-only).
export async function saveKey(key) {
  const clean = key.trim();
  if (!clean) throw new Error("The key is empty.");
  const name = (await post(clean, "query { viewer { name } }")).viewer?.name ?? "";
  await exec("mkdir", ["-p", `${home()}/.config/linear`]);
  const old = await readTextFile(KEY_FILE).catch(() => null);
  await writeTextFile(KEY_FILE, `# Linear personal API key, read by the herdr Tasks mod.\nlinear_api_key: "${clean}"\n`, old);
  await exec("chmod", ["600", KEY_FILE]).catch(() => null);
  setShared(KEY_SAVED, Date.now());
  return name;
}

const ISSUE = `
fragment issue on Issue {
  id identifier title url priority priorityLabel updatedAt branchName
  state { id name type }
  team { id key name }
  cycle { id number name isActive }
  project { name }
  parent { identifier title }
  assignee { id name displayName avatarUrl initials avatarBackgroundColor }
  creator { id }
  labels(first: 10) { nodes { name } }
}`;

// My teams' issues: everything in an active cycle (done ones too, like a sprint), and open ones outside it.
const VIEWER_QUERY = `
query {
  viewer {
    id name
    teams(first: 50) { nodes {
      id key name
      activeCycle { id number name startsAt endsAt }
      states(first: 100) { nodes { id name type position } }
    } }
  }
}`;

const ISSUES_QUERY = `
query($after: String) {
  issues(first: 100, after: $after, orderBy: updatedAt, filter: {
    team: { members: { some: { isMe: { eq: true } } } },
    or: [
      { cycle: { isActive: { eq: true } } },
      { state: { type: { nin: ["completed", "canceled"] } } }
    ]
  }) { pageInfo { hasNextPage endCursor } nodes { ...issue } }
}
${ISSUE}`;

// Linear's state types, in board order.
const TYPE_ORDER = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
const DONE_TYPES = new Set(["completed", "canceled", "duplicate"]);
export const categoryOfType = (type) => (type === "started" ? "indeterminate" : DONE_TYPES.has(type) ? "done" : "new");
const boardOrder = (type) => (TYPE_ORDER.includes(type) ? TYPE_ORDER.indexOf(type) : TYPE_ORDER.length);

function toIssue(n, me) {
  return {
    id: n.id,
    key: n.identifier,
    scope: n.cycle?.isActive ? "cycle" : "none",
    summary: n.title ?? "",
    status: n.state?.name ?? "",
    statusId: n.state?.id ?? "",
    stateType: n.state?.type ?? "",
    category: categoryOfType(n.state?.type),
    priority: n.priority ? n.priorityLabel ?? "" : "",
    urgent: n.priority === 1 || n.priority === 2,
    team: n.team?.key ?? "",
    teamId: n.team?.id ?? "",
    cycle: n.cycle ? n.cycle.name || `Cycle ${n.cycle.number}` : "",
    project: n.project?.name ?? "",
    parent: n.parent ? { key: n.parent.identifier, summary: n.parent.title } : null,
    assignee: n.assignee?.displayName || n.assignee?.name || "Unassigned",
    assigneePerson: person(n.assignee),
    mine: Boolean(me) && n.assignee?.id === me,
    // A ticket I filed waits in Triage with no assignee; my rail still lists it.
    filedByMe: Boolean(me) && !n.assignee && n.state?.type === "triage" && n.creator?.id === me,
    labels: (n.labels?.nodes ?? []).map((l) => l.name),
    branch: n.branchName ?? "",
    updated: n.updatedAt,
    url: n.url,
  };
}

const short = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");

const MAX_PAGES = 10;

// { nodes, truncated }: truncated when MAX_PAGES ran out before the last page.
async function fetchIssueNodes() {
  const nodes = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { issues } = await linear(ISSUES_QUERY, { after });
    nodes.push(...(issues?.nodes ?? []));
    if (!issues?.pageInfo?.hasNextPage) return { nodes, truncated: false };
    after = issues.pageInfo.endCursor;
  }
  return { nodes, truncated: true };
}

// { issues, columns, cycle, me, truncated } or { needsKey: true }. Columns merge the teams' states
// by name; each keeps its state id per team, as a move must pick the state of the issue's own team.
export async function fetchLinear() {
  let v, nodes, truncated;
  try {
    [{ viewer: v }, { nodes, truncated }] = await Promise.all([linear(VIEWER_QUERY), fetchIssueNodes()]);
  } catch (e) {
    if (e.noKey) return { needsKey: true };
    if (e.refused) return { needsKey: true, refused: true };
    throw e;
  }
  const teams = v.teams?.nodes ?? [];
  const byName = new Map();
  for (const team of teams) {
    for (const s of team.states?.nodes ?? []) {
      const c = byName.get(s.name) ?? { name: s.name, type: s.type, position: s.position, stateIds: [], byTeam: {} };
      c.stateIds.push(s.id);
      c.byTeam[team.id] = s.id;
      byName.set(s.name, c);
    }
  }
  const columns = [...byName.values()].sort((a, b) => boardOrder(a.type) - boardOrder(b.type) || a.position - b.position);
  const cycles = teams.filter((x) => x.activeCycle).map((x) => `${x.key} ${x.activeCycle.name || `Cycle ${x.activeCycle.number}`} (${short(x.activeCycle.startsAt)} to ${short(x.activeCycle.endsAt)})`);
  return {
    issues: nodes.map((n) => toIssue(n, v.id)),
    columns,
    cycle: cycles.join(", "),
    me: v.name ?? "",
    truncated,
  };
}

// ---- One issue in full, for the drawer ----

const PERSON = "id name displayName avatarUrl initials avatarBackgroundColor";
const RELATED = "id identifier title url state { name type color }";

const DETAIL_QUERY = `
query($id: String!) {
  viewer { id }
  issue(id: $id) {
    ...issue
    description createdAt estimate dueDate
    state { color }
    labels(first: 10) { nodes { name color } }
    creator { ${PERSON} }
    assignee { ${PERSON} }
    subscribers(first: 50) { nodes { ${PERSON} } }
    comments(first: 100) { nodes { id body createdAt parent { id } user { ${PERSON} } botActor { name } } }
    attachments(first: 50) { nodes { id title url sourceType createdAt metadata } }
    relations(first: 50) { nodes { type relatedIssue { ${RELATED} } } }
    inverseRelations(first: 50) { nodes { type issue { ${RELATED} } } }
    history(first: 100) { nodes {
      id createdAt updatedDescription fromTitle toTitle fromPriority toPriority fromEstimate toEstimate
      fromDueDate toDueDate archived trashed autoClosed autoArchived relationChanges { identifier type }
      actor { ${PERSON} } botActor { name }
      fromState { name color } toState { name color } fromAssignee { id name } toAssignee { id name }
      fromCycle { number name } toCycle { number name } fromProject { name } toProject { name }
      fromParent { identifier } toParent { identifier } attachment { title url }
      addedLabels { name color } removedLabels { name color } triageResponsibilityNotifiedUsers { name }
    } }
  }
}
${ISSUE}`;

const SUBSCRIBE = (on) => `mutation($id: String!) { ${on ? "issueSubscribe" : "issueUnsubscribe"}(id: $id) { success } }`;

// Linear shows full names; displayName is the short handle.
const person = (u) => (u ? { id: u.id, name: u.name || u.displayName || "", initials: u.initials ?? "", color: u.avatarBackgroundColor ?? null, avatar: u.avatarUrl ?? null } : null);
const avatarMarkdown = (people) => people.filter((p) => p?.avatar).map((p) => `![](${p.avatar})`).join("\n");

const PRIORITY = ["No priority", "Urgent", "High", "Medium", "Low"];
const points = (n) => `${n} point${n === 1 ? "" : "s"}`;
const cycleName = (c) => c.name || `Cycle ${c.number}`;
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

// relationChanges types: first letter a(dded) or r(emoved), then x blocks, b blocked by, r related, d duplicate.
const RELATION_WORDS = { x: "blocking", b: "blocked by", r: "related to", d: "a duplicate of", s: "similar to" };
const RELATION_NOUNS = { x: "blocking", b: "blocked by", r: "related", d: "duplicate", s: "similar" };
const PR_URL = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/;
const prName = (url) => { const m = PR_URL.exec(url ?? ""); return m ? `pull request ${m[1]} #${m[2]}` : null; };
const clip = (text, max = 48) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
function relationPhrases(changes, titles) {
  const name = (id) => (titles.get(id) ? `${id} ${clip(titles.get(id))}` : id);
  const byIssue = new Map();
  for (const c of changes ?? []) byIssue.set(c.identifier, [...(byIssue.get(c.identifier) ?? []), c.type]);
  return [...byIssue].map(([id, types]) => {
    const added = types.find((x) => x[0] === "a"), removed = types.find((x) => x[0] === "r");
    if (added && removed) return `changed the relation with ${id} from ${RELATION_NOUNS[removed[1]] ?? "related"} to ${RELATION_NOUNS[added[1]] ?? "related"}`;
    const kind = RELATION_WORDS[(added ?? removed)[1]] ?? "related to";
    return `${added ? "marked" : "unmarked"} this issue as ${kind} ${name(id)}`;
  });
}

// One history entry as an activity event: { id, at, actor, kind, text, labels }. kind picks the icon.
function historyEvent(h, titles) {
  const actor = person(h.actor) ?? { name: h.botActor?.name ?? "Linear", initials: "", color: null, avatar: null, bot: true };
  const parts = [];
  let kind = "edit";
  if (h.toState) { parts.push(h.fromState ? `moved from ${h.fromState.name} to ${h.toState.name}` : `moved to ${h.toState.name}`); kind = "state"; }
  if (h.toAssignee && h.toAssignee.id === h.actor?.id) parts.push("self-assigned the issue");
  else if (h.toAssignee) parts.push(`assigned the issue to ${h.toAssignee.name}`);
  else if (h.fromAssignee) parts.push(`unassigned ${h.fromAssignee.name}`);
  if (h.toPriority != null && h.toPriority !== h.fromPriority) parts.push(h.toPriority ? `set priority to ${PRIORITY[h.toPriority]}` : "removed the priority");
  if (h.toEstimate != null && h.fromEstimate != null) parts.push(`${h.toEstimate > h.fromEstimate ? "increased" : "decreased"} estimate from ${points(h.fromEstimate)} to ${points(h.toEstimate)}`);
  else if (h.toEstimate != null) parts.push(`set estimate to ${points(h.toEstimate)}`);
  else if (h.fromEstimate != null) parts.push("removed the estimate");
  if (h.toCycle) { parts.push(h.fromCycle ? `moved the issue from ${cycleName(h.fromCycle)} to ${cycleName(h.toCycle)}` : `added issue to ${cycleName(h.toCycle)}`); kind = kind === "edit" ? "cycle" : kind; }
  else if (h.fromCycle) parts.push(`removed the issue from ${cycleName(h.fromCycle)}`);
  if (h.toProject) parts.push(`added the issue to project ${h.toProject.name}`);
  else if (h.fromProject) parts.push(`removed the issue from project ${h.fromProject.name}`);
  if (h.toParent) parts.push(`made this a sub-issue of ${h.toParent.identifier}`);
  else if (h.fromParent) parts.push(`removed the parent ${h.fromParent.identifier}`);
  if (h.toTitle && h.fromTitle) parts.push(`renamed the issue from "${h.fromTitle}"`);
  if (h.toDueDate) parts.push(`set the due date to ${h.toDueDate}`);
  else if (h.fromDueDate) parts.push("removed the due date");
  if (h.removedLabels?.length) parts.push(`removed label${h.removedLabels.length > 1 ? "s" : ""} ${listOf(h.removedLabels.map((l) => l.name))}`);
  const relations = relationPhrases(h.relationChanges, titles);
  if (relations.length) { parts.push(...relations); if (kind === "edit") kind = "relation"; }
  if (h.attachment) { parts.push(`linked ${prName(h.attachment.url) ?? clip(h.attachment.title || h.attachment.url)}`); if (kind === "edit") kind = "link"; }
  if (h.triageResponsibilityNotifiedUsers?.length) { parts.push(`notified ${listOf(h.triageResponsibilityNotifiedUsers.map((u) => u.name))}`); kind = "notify"; }
  if (h.autoClosed) parts.push("closed the issue automatically");
  else if (h.archived || h.autoArchived) parts.push("archived the issue");
  if (h.trashed) parts.push("deleted the issue");
  if (h.updatedDescription && !parts.length) parts.push("updated the description");
  // Added labels go last: the page draws them as coloured chips after the text.
  const labels = h.addedLabels ?? [];
  if (labels.length) parts.push(`added label${labels.length > 1 ? "s" : ""}`);
  if (!parts.length) return null;
  return { id: h.id, at: h.createdAt, actor, kind, color: h.toState?.color ?? null, text: listOf(parts), labels };
}

// Inverse relations read from the other side: their "blocks" is "blocked by" here.
function relationGroups(n) {
  const groups = { "Blocked by": [], Blocking: [], Related: [], Duplicate: [], Similar: [] };
  const issue = (x) => ({ key: x.identifier, summary: x.title, url: x.url, state: x.state?.name ?? "", stateType: x.state?.type ?? "", color: x.state?.color ?? null });
  for (const r of n.relations?.nodes ?? []) {
    const name = { blocks: "Blocking", related: "Related", duplicate: "Duplicate", similar: "Similar" }[r.type] ?? "Related";
    groups[name].push(issue(r.relatedIssue));
  }
  for (const r of n.inverseRelations?.nodes ?? []) {
    const name = { blocks: "Blocked by", related: "Related", duplicate: "Duplicate", similar: "Similar" }[r.type] ?? "Related";
    groups[name].push(issue(r.issue));
  }
  return Object.entries(groups).filter(([, list]) => list.length).map(([name, list]) => ({ name, issues: list }));
}

function attachmentOf(a) {
  const m = a.metadata ?? {};
  const pr = a.sourceType === "github" && PR_URL.test(a.url ?? "");
  const state = pr ? (m.draft ? "draft" : m.status ?? "open") : null;
  return { id: a.id, title: a.title || a.url, url: a.url, pr, state, repo: m.repoName ?? "", number: m.number ?? null, created: a.createdAt };
}

export async function fetchLinearIssue(key) {
  const { viewer, issue: n } = await linear(DETAIL_QUERY, { id: key });
  if (!n) throw new Error(`${key} was not found in Linear`);
  const me = snapshotLinear()?.issues?.find((x) => x.key === key)?.mine;
  const all = (n.comments?.nodes ?? [])
    .map((c) => ({ id: c.id, parent: c.parent?.id ?? null, person: person(c.user) ?? { name: c.botActor?.name ?? "", initials: "", color: null, avatar: null, bot: true }, created: c.createdAt, body: c.body ?? "" }))
    .map((c) => ({ ...c, author: c.person.name }))
    .sort((a, b) => (a.created < b.created ? -1 : 1));
  const comments = all.filter((c) => !c.parent || !all.some((p) => p.id === c.parent))
    .map((c) => ({ ...c, replies: all.filter((r) => r.parent === c.id) }));
  const relations = relationGroups(n);
  const titles = new Map(relations.flatMap((g) => g.issues.map((x) => [x.key, x.summary])));
  const creator = person(n.creator);
  const events = [
    ...(creator ? [{ id: "created", at: n.createdAt, actor: creator, kind: "created", text: "created the issue", labels: [] }] : []),
    ...(n.history?.nodes ?? []).map((h) => historyEvent(h, titles)).filter(Boolean),
  ].sort((a, b) => (a.at < b.at ? -1 : 1));
  const subscribers = (n.subscribers?.nodes ?? []).map(person);
  const assignee = person(n.assignee);
  const people = [creator, assignee, ...subscribers, ...all.map((c) => c.person), ...events.map((e) => e.actor)];
  return {
    ...toIssue(n, null),
    mine: Boolean(me),
    description: n.description || "*No description.*",
    reporter: creator?.name ?? "",
    creator,
    assignee: assignee?.name ?? "Unassigned",
    assigneePerson: assignee,
    stateColor: n.state?.color ?? null,
    labelColors: Object.fromEntries((n.labels?.nodes ?? []).map((l) => [l.name, l.color])),
    estimate: n.estimate ?? null,
    due: n.dueDate ?? null,
    created: n.createdAt,
    comments,
    commentCount: all.length,
    events,
    attachments: (n.attachments?.nodes ?? []).map(attachmentOf).sort((a, b) => (a.created < b.created ? 1 : -1)),
    relations,
    subscribers,
    subscribed: subscribers.some((p) => p.id === viewer?.id),
    // fetch-image.mjs downloads them, sending the key to Linear's own hosts only.
    images: [n.description, ...all.map((c) => c.body), avatarMarkdown(people)].flatMap((text) => trackImages("linear", text ?? "")),
  };
}

export async function setLinearSubscribed(issueId, on) {
  const r = await linear(SUBSCRIBE(on), { id: issueId });
  if (!r[on ? "issueSubscribe" : "issueUnsubscribe"]?.success) throw new Error(`Linear did not ${on ? "subscribe" : "unsubscribe"} you.`);
}

// parentId makes it a reply in that comment's thread.
export async function postLinearComment(issueId, body, parentId = null) {
  const input = { issueId, body, ...(parentId ? { parentId } : {}) };
  const r = await linear(`mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, { input });
  if (!r.commentCreate?.success) throw new Error("Linear did not save the comment.");
}

// ---- Status moves: optimistic, like Jira's (data.js), in their own shared key ----

const PENDING_LIMIT_MS = 60000;
export const snapshotLinear = () => shared("tasks.snapshot")?.linear ?? null;

export function withLinearMoves(issues) {
  const moves = shared(MOVES) ?? {};
  const now = Date.now();
  return issues.map((x) => {
    const m = moves[x.key];
    if (!m || (m.state === "pending" && now - m.at > PENDING_LIMIT_MS)) return x;
    return { ...x, status: m.status, statusId: m.statusId, stateType: m.type, category: categoryOfType(m.type), moving: m.state === "pending" };
  });
}

function setMove(key, move) {
  const moves = { ...(shared(MOVES) ?? {}) };
  if (move) moves[key] = move;
  else delete moves[key];
  setShared(MOVES, moves);
}

export async function moveIssue(issue, column) {
  const stateId = column.byTeam?.[issue.teamId];
  if (!stateId) {
    notify({ title: `${issue.key} stayed in ${issue.status}`, body: `Team ${issue.team} has no "${column.name}" state.`, level: "error" });
    return;
  }
  if (stateId === issue.statusId) return;
  const seq = `${Date.now()}-${Math.random()}`;
  setMove(issue.key, { state: "pending", seq, at: Date.now(), status: column.name, statusId: stateId, type: column.type });
  const latest = () => (shared(MOVES) ?? {})[issue.key]?.seq === seq;
  try {
    const r = await linear(`mutation($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { state { id name type } } } }`,
      { id: issue.id, stateId });
    const s = r.issueUpdate?.issue?.state;
    if (!r.issueUpdate?.success || !s) throw new Error("Linear did not save the move.");
    if (latest()) setMove(issue.key, { state: "ok", seq, at: Date.now(), status: s.name, statusId: s.id, type: s.type });
  } catch (error) {
    if (latest()) setMove(issue.key, null);
    notify({ title: `${issue.key} stayed in ${issue.status}`, body: String(error.message ?? error), level: "error" });
  }
}

export function pruneLinearMoves(fetchStartedAt) {
  const moves = shared(MOVES) ?? {};
  const keep = Object.fromEntries(Object.entries(moves).filter(([, m]) =>
    m.state === "ok" ? m.at > fetchStartedAt : Date.now() - m.at < PENDING_LIMIT_MS));
  if (Object.keys(keep).length !== Object.keys(moves).length) setShared(MOVES, keep);
}
