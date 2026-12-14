// hx ticket: ticket drafts an agent posts for Alex to review in Developer tools > Tickets before
// anything is filed. Alex approves or rejects each draft, and the answer goes back to the agent.
// The agent files an approved draft with the new-ticket skill, then records the key it got.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fold, isPending, nextId, ordered, ticketMeta as meta, trackerName, undelivered } from "../mods/developer-tools/ticket-store.js";
import { oneLine } from "./decide.mjs";
import { answerCommand, askerOf, deliveryText as sentText, need, parse, print, reviewStore } from "./review-queue.mjs";

let storeOverride = null;
const storePath = () => storeOverride || process.env.HX_TICKETS || join(homedir(), ".claude", "tickets", "drafts.jsonl");
const store = reviewStore({ path: storePath, fold, prefix: "T", noun: "ticket draft", list: "hx ticket list" });
const deliveryText = (d) => sentText(d, "hx ticket deliver <id>");
const MAX_BODY = 64 * 1024;
const TRACKERS = ["linear", "jira"];

export const TICKET_USAGE = `Ticket drafts for Alex (reviewed in Developer tools > Tickets; one draft per ticket)
  hx ticket add --title "<summary>" --body-file <draft.md> [--tracker linear|jira] [--team RPT]
                [--type Bug] [--points 3] [--repo RP_25] [--parent <KEY>] [--batch "<name>"]
                [--replaces <T-n>] [--asker <target>]
                                       prints the id (T-n). Do not file it until Alex approves:
                                       the answer comes to your pane as "Ticket draft T-n ... approved|rejected"
  hx ticket filed <T-n> <KEY> [--url <url>]   after filing an approved draft
  hx ticket list [--pending] [--json]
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

function message(r) {
  const head = `Ticket draft ${r.id} for ${trackerName(r)}: "${oneLine(r.title)}"`;
  const note = r.verdict_note ? `: "${oneLine(r.verdict_note)}"` : "";
  // Alex approved this exact text: a note that asks for a change means a new draft, not an edit at filing time.
  if (r.status === "approved") return `${head} -> approved by ${r.answered_by}${note}. File it now with the new-ticket skill exactly as drafted, then run: hx ticket filed ${r.id} <KEY>.${note ? ` If the note asks for a change to the text, do not file: post the changed draft with hx ticket add ... --replaces ${r.id}.` : ""}`;
  return `${head} -> rejected by ${r.answered_by}${note}. Do not file it. Rewrite the draft, then hx ticket add ... --replaces ${r.id}.`;
}

const stateText = (r) => (r.status === "pending" ? "pending" : r.status === "filed" ? `filed as ${r.key}`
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
    `Asker:    ${r.asker?.name ?? "?"}${r.asker?.terminal ? ` (${r.asker.terminal})` : ""}`,
    `Created:  ${r.created_at}`,
    ...(r.answered_at ? [`Answer:   ${r.status === "filed" ? "approved" : r.status}${r.verdict_note ? `: ${r.verdict_note}` : ""}  (${r.answered_by ?? "-"}, ${r.answered_at})`] : []),
    ...(r.delivery ? [`Delivery: ${deliveryText(r.delivery)}`] : []),
    "",
    r.body,
  ].join("\n");
}

export function ticket(argv, hx) {
  const { pos, opt } = parse(argv);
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

  if (sub === "show") {
    const r = store.get(store.read(), need(rest[0], "an id"));
    return print(opt, r, showText(r));
  }

  if (sub === "filed") {
    const key = oneLine(need(rest[1], "the key the tracker gave (hx ticket filed T-n RPT-123)")).toUpperCase();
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
