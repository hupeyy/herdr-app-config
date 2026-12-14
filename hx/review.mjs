// hx review: drafted PR reviews an agent posts for Alex to check in Developer tools > Reviews before
// anything goes to GitHub. Alex approves or rejects each one, and the answer goes back to the agent.
// The agent posts an approved review exactly as drafted, then records that it did.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fold, isPending, nextId, ordered, outcomeName, OUTCOMES, parsePr, POST_LABEL, POSTED_LABEL, prLabel, prsLabel, undelivered } from "../mods/developer-tools/pr-store.js";
import { oneLine } from "./decide.mjs";
import { answerCommand, askerOf, deliveryText as sentText, need, parse, print, reviewStore } from "./review-queue.mjs";

let storeOverride = null;
const storePath = () => storeOverride || process.env.HX_REVIEWS || join(homedir(), ".claude", "reviews", "reviews.jsonl");
const store = reviewStore({ path: storePath, fold, prefix: "R", noun: "review", list: "hx review list" });
const deliveryText = (d) => sentText(d, "hx review deliver <id>");
const MAX_FILE = 64 * 1024;
const RISKS = ["low", "med", "high"];
const TAGS = ["technical", "business"];

export const REVIEW_USAGE = `PR reviews for Alex (checked in Developer tools > Reviews before anything posts; one per PR or FE+BE pair)
  hx review add --pr <repo#n|owner/repo#n|url> [--pr <paired PR>] --outcome ${Object.keys(OUTCOMES).join("|")}
                --result "<one line>" [--risk low|med|high] [--body-file <review.md>]
                [--comments-file <comments.json>] [--batch "<sweep name>"] [--replaces <R-n>] [--asker <target>]
                                       comments.json: [{"pr":"RP_25#12","path":"src/a.ts","line":40,
                                       "body":"...","tag":"technical|business"}] ("pr" only for a pair).
                                       Prints the id (R-n). Do not post until Alex approves:
                                       the answer comes to your pane as "PR review R-n ... approved|rejected"
  hx review posted <R-n> [--url <review url>]   after posting an approved review
  hx review list [--pending] [--json]
  hx review show <R-n> [--json]        the whole draft, its status and Alex's answer
  hx review approve <R-n> [note...] [--outcome <other outcome>] | reject <R-n> <note...> (send back to the agent)
                                       the Reviews page only (refused from an agent pane: a relay
                                       cannot approve). hx review undo <R-n>: before it is posted
  hx review deliver <R-n> | withdraw <R-n> --reason "<why>"
  The store is ~/.claude/reviews/reviews.jsonl (append-only); --store <file> or HX_REVIEWS uses another.`;

function readText(path, what) {
  const abs = resolve(path);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`${path}: no such file`);
  if (statSync(abs).size > MAX_FILE) throw new Error(`${path}: larger than 64 KB; trim the ${what}`);
  return readFileSync(abs, "utf8").trim();
}

function readComments(path, prs) {
  let list;
  try { list = JSON.parse(readText(path, "comments")); } catch (e) { throw new Error(`${path}: ${e.message}`); }
  if (!Array.isArray(list)) throw new Error(`${path}: a JSON array of comments`);
  return list.map((c, i) => {
    const at = `${path}[${i}]`;
    const body = String(c?.body ?? "").trim();
    if (!body) throw new Error(`${at}: body is empty`);
    if (!c.path) throw new Error(`${at}: needs a path (the file the comment anchors to)`);
    const line = c.line == null ? null : Number(c.line);
    if (line !== null && !(Number.isInteger(line) && line > 0)) throw new Error(`${at}: line is a positive number, not ${c.line}`);
    const tag = c.tag ? String(c.tag).toLowerCase() : null;
    if (tag && !TAGS.includes(tag)) throw new Error(`${at}: tag is ${TAGS.join(" or ")}, not ${c.tag}`);
    // With one PR every comment is on it; with a pair, each must name its PR.
    const pr = c.pr ? parsePr(c.pr, prs[0].owner) : prs.length === 1 ? prs[0] : null;
    if (!pr) throw new Error(`${at}: name the PR ("pr": "repo#n"), this review has ${prs.length}`);
    if (!prs.some((p) => p.url === pr.url)) throw new Error(`${at}: ${prLabel(pr)} is not one of this review's PRs`);
    return { pr: prLabel(pr), path: oneLine(c.path), line, body, tag };
  });
}

// What the agent posts for each outcome. The drafted text stays as it is; only the event changes.
const POST_HOW = {
  approve: "Submit the review with event APPROVE, with the drafted body and comments (none if there are none).",
  comment: "Submit the drafted body and comments as one review with event COMMENT.",
  "request-changes": "Submit the drafted body and comments as one review with event REQUEST_CHANGES.",
  "fix-approve": "Fix the findings in the PR worktree (a failing test first for a behaviour fix), show Alex the diff and ask before pushing; after the push, approve with a one-line body that lists what was fixed.",
};

function message(r) {
  const head = `PR review ${r.id} for ${prsLabel(r)} (${r.comments.length} comment${r.comments.length === 1 ? "" : "s"})`;
  const note = r.verdict_note ? `: "${oneLine(r.verdict_note)}"` : "";
  if (r.status === "approved") {
    const changed = r.outcome !== r.drafted ? ` ${r.answered_by} changed the outcome from ${OUTCOMES[r.drafted]} to ${OUTCOMES[r.outcome]}.` : "";
    // Alex approved this exact text: a note that asks for a change means a new draft, not an edit while posting.
    return `${head} -> ${r.answered_by} chose "${POST_LABEL[r.outcome]}"${note}.${changed} ${POST_HOW[r.outcome]} The text is in hx review show ${r.id}; post it as drafted, then run: hx review posted ${r.id}.${note ? ` If the note asks for a change to the text, do not post: send the changed draft with hx review add ... --replaces ${r.id}.` : ""}`;
  }
  return `${head} -> sent back by ${r.answered_by}${note}. Do not post it. Change the draft, then hx review add ... --replaces ${r.id}.`;
}

const stateText = (r) => (r.status === "pending" ? "pending"
  : r.status === "posted" ? `posted: ${POSTED_LABEL[r.outcome]}`
  : r.status === "rejected" ? `sent back${r.verdict_note ? `: ${oneLine(r.verdict_note)}` : ""}${undelivered(r) ? " [NOT delivered]" : ""}`
  : `${r.status === "approved" ? `approved: ${POST_LABEL[r.outcome]}` : r.status}${r.verdict_note ? `: ${oneLine(r.verdict_note)}` : ""}${undelivered(r) ? " [NOT delivered]" : ""}`);

function listText(records) {
  if (!records.length) return "no PR reviews";
  return ordered(records).map((r) => `  ${r.id.padEnd(5)} ${stateText(r)}  |  ${prsLabel(r)}  |  ${outcomeName(r)}, ${r.comments.length} comments, ${r.asker?.name ?? "?"}`).join("\n");
}

function showText(r) {
  return [
    `${r.id}  ${stateText(r)}`,
    `PRs:      ${r.prs.map((p) => p.url).join("  ")}`,
    `Outcome:  ${outcomeName(r)}${r.outcome !== r.drafted ? ` (drafted as ${OUTCOMES[r.drafted]})` : ""}${r.risk ? `  (risk:${r.risk})` : ""}`,
    `Result:   ${r.result}`,
    ...(r.batch ? [`Batch:    ${r.batch}`] : []),
    ...(r.replaces ? [`Replaces: ${r.replaces}`] : []),
    `Asker:    ${r.asker?.name ?? "?"}${r.asker?.terminal ? ` (${r.asker.terminal})` : ""}`,
    `Created:  ${r.created_at}`,
    ...(r.answered_at ? [`Answer:   ${r.status === "posted" ? "approved" : r.status}${r.verdict_note ? `: ${r.verdict_note}` : ""}  (${r.answered_by ?? "-"}, ${r.answered_at})`] : []),
    ...(r.delivery ? [`Delivery: ${deliveryText(r.delivery)}`] : []),
    ...(r.body ? ["", "Review body:", r.body] : []),
    ...r.comments.flatMap((c, i) => ["", `Comment ${i + 1}: ${c.pr} ${c.path}${c.line ? `:${c.line}` : ""}${c.tag ? ` [${c.tag}]` : ""}`, c.body]),
  ].join("\n");
}

export function review(argv, hx) {
  const { pos, opt } = parse(argv, ["pr"]);
  const [sub, ...rest] = pos;
  storeOverride = opt.store ?? null;

  if (sub === "add") {
    if (!opt.pr?.length) throw new Error("missing --pr (hx help)");
    const prs = opt.pr.map((ref) => {
      const p = parsePr(ref);
      if (!p) throw new Error(`--pr ${ref}: use repo#n, owner/repo#n or a PR url`);
      return p;
    });
    if (prs.length > 2) throw new Error("one review covers one PR or an FE+BE pair; add one per PR");
    const outcome = need(opt.outcome, "--outcome").toLowerCase();
    if (!OUTCOMES[outcome]) throw new Error(`--outcome is ${Object.keys(OUTCOMES).join(", ")}, not ${opt.outcome}`);
    const risk = opt.risk ? opt.risk.toLowerCase().replace(/^risk:/, "") : null;
    if (risk && !RISKS.includes(risk)) throw new Error(`--risk is ${RISKS.join(", ")}, not ${opt.risk}`);
    const body = opt["body-file"] ? readText(opt["body-file"], "review body") : "";
    const comments = opt["comments-file"] ? readComments(opt["comments-file"], prs) : [];
    if (outcome === "approve" && (body || comments.length)) throw new Error("--outcome approve posts no body and no comments; use comment or fix-approve");
    const fields = {
      prs: prs.map(({ repo, number, url }) => ({ repo, number, url })),
      risk,
      result: oneLine(need(opt.result, "--result")),
      outcome,
      body,
      comments,
      batch: opt.batch ? oneLine(opt.batch) : null,
      replaces: opt.replaces ? store.get(store.read(), opt.replaces).id : null,
      asker: askerOf(hx, opt),
    };
    const e = store.append((records) => ({ ev: "add", id: nextId(records), ...fields }));
    return print(opt, { id: e.id }, `${e.id}: waiting for Alex in Developer tools > Reviews. Do not post it until the answer comes.`);
  }

  if (sub === "list" || !sub) {
    const records = store.read().filter((r) => !opt.pending || isPending(r));
    return print(opt, records, listText(records));
  }

  if (sub === "show") {
    const r = store.get(store.read(), need(rest[0], "an id"));
    return print(opt, r, showText(r));
  }

  if (sub === "posted") {
    const e = store.append((records) => {
      const r = store.get(records, need(rest[0], "an id"));
      if (r.status !== "approved") throw new hx.Refused(`${r.id} is ${r.status}: only an approved review can be posted`);
      return { ev: "posted", id: r.id, url: opt.url ? oneLine(opt.url) : null };
    });
    return print(opt, { id: e.id }, `${e.id} posted`);
  }

  if (answerCommand(hx, store, sub, rest, opt, { isPending, message, retry: "hx review deliver <id>", approveFields: (o) => {
    if (o.outcome === undefined) return {};
    const outcome = o.outcome.toLowerCase();
    if (!OUTCOMES[outcome]) throw new Error(`--outcome is ${Object.keys(OUTCOMES).join(", ")}, not ${o.outcome}`);
    return { outcome };
  } })) return;

  throw new Error(`unknown: hx review ${sub} (hx help)`);
}
