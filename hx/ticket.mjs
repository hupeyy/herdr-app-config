// hx ticket: ticket drafts an agent posts for Alex to review in Developer tools > Tickets before
// anything is filed. Alex approves or rejects each draft, and the answer goes back to the agent.
// The agent files an approved draft with the new-ticket skill, then records the key it got.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fold, isFollowUp, isPending, nextId, ordered, ticketMeta as meta, trackerName, triggerText, undelivered } from "../mods/developer-tools/ticket-store.js";
import { oneLine } from "./decide.mjs";
import { answerCommand, askerOf, deliveryText as sentText, need, parse, print, reviewStore } from "./review-queue.mjs";

let storeOverride = null;
const storePath = () => storeOverride || process.env.HX_TICKETS || join(homedir(), ".claude", "tickets", "drafts.jsonl");
const store = reviewStore({ path: storePath, fold, prefix: "T", noun: "ticket draft", list: "hx ticket list" });
const deliveryText = (d) => sentText(d, "hx ticket deliver <id>");
const MAX_BODY = 64 * 1024;
const TRACKERS = ["linear", "jira", "none"];
const PR_REF = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/;

export const TICKET_USAGE = `Ticket drafts for Alex (reviewed in Developer tools > Tickets; one draft per ticket)
  hx ticket add --title "<summary>" --body-file <draft.md> [--tracker linear|jira] [--team RPT]
                [--type Bug] [--points 3] [--repo RP_25] [--parent <KEY>] [--batch "<name>"]
                [--replaces <T-n>] [--asker <target>]
                [--trigger "<when, in words>" --when-merged <repo#n> ... | --when-date <YYYY-MM-DD>]
                                       --tracker none: a to-do, not a ticket. --trigger makes it a follow-up:
                                       due when every --when-merged PR is merged, or on --when-date.
                                       prints the id (T-n). Do not file it until Alex approves:
                                       the answer comes to your pane as "Ticket draft T-n ... approved|rejected"
  hx ticket filed <T-n> <KEY> [--url <url>]   after filing an approved draft
  hx ticket list [--pending] [--json]
  hx ticket due [--all] [--json]       pending follow-ups whose trigger is met (asks GitHub); --all adds the rest
  hx ticket show <T-n> [--json]        the whole draft, its status and Alex's answer
  hx ticket approve <T-n> [note...] | reject <T-n> <note...> | undo <T-n>
                                       the Tickets page only (refused from an agent pane: a relay
                                       cannot approve). undo: before it is filed
  hx ticket deliver <T-n> | withdraw <T-n> --reason "<why>"
  The store is ~/.claude/tickets/drafts.jsonl (append-only); --store <file> or HX_TICKETS uses another.`;

function readBody(path) {
  const abs = resolve(path);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`${path}: no such file`);
  if (statSync(abs).size > MAX_BODY) throw new Error(`${path}: larger than 64 KB; trim the draft`);
  const body = readFileSync(abs, "utf8").trim();
  if (!body) throw new Error(`${path}: the draft body is empty`);
  return body;
}

function whenFields(opt) {
  const merged = (opt["when-merged"] ?? []).map((ref) => {
    if (!PR_REF.test(oneLine(ref))) throw new Error(`--when-merged is repo#n or owner/repo#n, not ${ref}`);
    return oneLine(ref);
  });
  const date = opt["when-date"] ? oneLine(opt["when-date"]) : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--when-date is YYYY-MM-DD, not ${date}`);
  const trigger = opt.trigger ? oneLine(opt.trigger) : null;
  if ((merged.length || date) && !trigger) throw new Error("--when-merged and --when-date need --trigger (what Alex should check, in words)");
  if (trigger && !merged.length && !date) throw new Error("--trigger needs --when-merged or --when-date, so hx ticket due can check it (no PR: give a review date)");
  return { trigger, when_merged: merged, when_date: date };
}

// One GitHub call for every PR the follow-ups wait on: "repo#n" -> merged?
function mergedPrs(refs) {
  const unique = [...new Set(refs)];
  if (!unique.length) return new Map();
  const fields = unique.map((ref, i) => {
    const [, owner, repo, n] = ref.match(PR_REF);
    return `p${i}: repository(owner: ${JSON.stringify(owner ?? "ripplepoint")}, name: ${JSON.stringify(repo)}) { pullRequest(number: ${n}) { merged } }`;
  });
  const out = spawnSync("gh", ["api", "graphql", "-f", `query={${fields.join(" ")}}`], { encoding: "utf8" });
  if (out.status !== 0 && !out.stdout) throw new Error(`gh: ${oneLine(out.stderr || "failed")}`);
  const data = JSON.parse(out.stdout).data ?? {};
  return new Map(unique.map((ref, i) => [ref, data[`p${i}`]?.pullRequest?.merged === true]));
}

// Why a pending follow-up is due now, or null while it waits.
function dueReason(r, merged, today) {
  if (r.when_merged.length && r.when_merged.every((ref) => merged.get(ref))) return `${r.when_merged.join(", ")} merged`;
  if (r.when_date && r.when_date <= today) return `date ${r.when_date} reached`;
  return null;
}

function message(r) {
  const head = `Ticket draft ${r.id} for ${trackerName(r)}: "${oneLine(r.title)}"`;
  const note = r.verdict_note ? `: "${oneLine(r.verdict_note)}"` : "";
  // Alex approved this exact text: a note that asks for a change means a new draft, not an edit at filing time.
  if (r.status === "approved" && r.tracker === "none") return `${head} -> approved by ${r.answered_by}${note}. Do it now, then run: hx ticket filed ${r.id} DONE.`;
  if (r.status === "approved") return `${head} -> approved by ${r.answered_by}${note}. File it now with the new-ticket skill exactly as drafted, then run: hx ticket filed ${r.id} <KEY>.${note ? ` If the note asks for a change to the text, do not file: post the changed draft with hx ticket add ... --replaces ${r.id}.` : ""}`;
  return `${head} -> rejected by ${r.answered_by}${note}. Do not file it. Rewrite the draft, then hx ticket add ... --replaces ${r.id}.`;
}

const stateText = (r) => (r.status === "pending" ? (isFollowUp(r) ? "follow-up" : "pending") : r.status === "filed" ? `filed as ${r.key}`
  : `${r.status}${r.verdict_note ? `: ${oneLine(r.verdict_note)}` : ""}${undelivered(r) ? " [NOT delivered]" : ""}`);


function listText(records) {
  if (!records.length) return "no ticket drafts";
  return ordered(records).map((r) => `  ${r.id.padEnd(5)} ${stateText(r)}  |  ${oneLine(r.title)}  |  ${meta(r)}, ${r.asker?.name ?? "?"}`).join("\n");
}

function showText(r) {
  return [
    `${r.id}  ${stateText(r)}`,
    `Title:    ${r.title}`,
    `Where:    ${meta(r)}`,
    ...(r.batch ? [`Batch:    ${r.batch}`] : []),
    ...(r.replaces ? [`Replaces: ${r.replaces}`] : []),
    ...(isFollowUp(r) ? [`Due:      ${triggerText(r)}`] : []),
    `Asker:    ${r.asker?.name ?? "?"}${r.asker?.terminal ? ` (${r.asker.terminal})` : ""}`,
    `Created:  ${r.created_at}`,
    ...(r.answered_at ? [`Answer:   ${r.status === "filed" ? "approved" : r.status}${r.verdict_note ? `: ${r.verdict_note}` : ""}  (${r.answered_by ?? "-"}, ${r.answered_at})`] : []),
    ...(r.delivery ? [`Delivery: ${deliveryText(r.delivery)}`] : []),
    "",
    r.body,
  ].join("\n");
}

export function ticket(argv, hx) {
  const { pos, opt } = parse(argv, ["when-merged"]);
  const [sub, ...rest] = pos;
  storeOverride = opt.store ?? null;

  if (sub === "add") {
    const tracker = (opt.tracker ?? "linear").toLowerCase();
    if (!TRACKERS.includes(tracker)) throw new Error(`--tracker is linear or jira, not ${opt.tracker}`);
    const points = opt.points === undefined ? null : Number(opt.points);
    if (points !== null && !(points >= 0)) throw new Error(`--points is a number, not ${opt.points}`);
    const fields = {
      title: oneLine(need(opt.title, "--title")),
      body: readBody(need(opt["body-file"], "--body-file")),
      tracker,
      team: opt.team ? oneLine(opt.team).toUpperCase() : null,
      type: opt.type ? oneLine(opt.type) : null,
      points,
      repo: opt.repo ? oneLine(opt.repo) : null,
      parent: opt.parent ? oneLine(opt.parent).toUpperCase() : null,
      batch: opt.batch ? oneLine(opt.batch) : null,
      ...whenFields(opt),
      replaces: opt.replaces ? store.get(store.read(), opt.replaces).id : null,
      asker: askerOf(hx, opt),
    };
    const e = store.append((records) => ({ ev: "add", id: nextId(records), ...fields }));
    return print(opt, { id: e.id }, `${e.id}: waiting for Alex in Developer tools > Tickets. Do not file it until the answer comes.`);
  }

  if (sub === "list" || !sub) {
    const records = store.read().filter((r) => !opt.pending || isPending(r));
    return print(opt, records, listText(records));
  }

  if (sub === "due") {
    const waiting = store.read().filter((r) => isPending(r) && isFollowUp(r));
    const merged = mergedPrs(waiting.flatMap((r) => r.when_merged));
    const today = new Date().toISOString().slice(0, 10);
    const rows = ordered(waiting).map((r) => ({ id: r.id, title: r.title, due: dueReason(r, merged, today), when: triggerText(r) }))
      .filter((x) => opt.all || x.due);
    const text = rows.length ? rows.map((x) => `  ${x.id.padEnd(5)} ${x.due ? `DUE (${x.due})` : "waiting"}  |  ${oneLine(x.title)}  |  ${x.when}`).join("\n")
      : `no follow-up is due (${waiting.length} waiting)`;
    return print(opt, rows, text);
  }

  if (sub === "show") {
    const r = store.get(store.read(), need(rest[0], "an id"));
    return print(opt, r, showText(r));
  }

  if (sub === "filed") {
    const key = oneLine(need(rest[1], "the key the tracker gave (hx ticket filed T-n RPT-123; DONE for a to-do)")).toUpperCase();
    const e = store.append((records) => {
      const r = store.get(records, need(rest[0], "an id"));
      if (r.status !== "approved") throw new hx.Refused(`${r.id} is ${r.status}: only an approved draft can be filed`);
      return { ev: "filed", id: r.id, key, url: opt.url ? oneLine(opt.url) : null };
    });
    return print(opt, { id: e.id, key }, `${e.id} filed as ${key}`);
  }

  if (answerCommand(hx, store, sub, rest, opt, { isPending, message, retry: "hx ticket deliver <id>" })) return;

  throw new Error(`unknown: hx ticket ${sub} (hx help)`);
}
