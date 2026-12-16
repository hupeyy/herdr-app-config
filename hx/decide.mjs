// hx decide: one place for the decisions agents need from Alex. Agents add a decision once, Alex
// answers it once (in the Decisions mod or here), and the answer goes to whoever acts on it.
// The store is an append-only event log; the current state is its fold (mods/decisions/store.js).

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fold, groups, isOpen, nextId, undelivered } from "../mods/decisions/store.js";

// --store or HX_DECISIONS points at another store (tests); HX_DECIDE_MANAGER names the manager's pane.
let storeOverride = null;
const storePath = () => storeOverride || process.env.HX_DECISIONS || join(homedir(), ".claude", "decisions", "decisions.jsonl");
const managerTarget = () => process.env.HX_DECIDE_MANAGER || "managers";

const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 10000; // a writer holds the lock for milliseconds; older means it died

export const DECIDE_USAGE = `Decisions for Alex (one store, shown in the Decisions panel; answers go back to the asker)
  hx decide add --decision "<one line>" --context "<plain words>" --suggestion "<answer>"
                                       context: plain language Alex can decide from in a minute: what is
                                       going on, and what each option means for Alex or the users (cost,
                                       risk, can it be undone). Under ~90 words, everyday words, no code
                                       names, file paths, commits, flags or unexplained acronyms. add
                                       warns on stderr when it reads as technical: edit it then.
                                       suggestion: one answer Alex can take as is (one of the --option
                                       values when given), not a list of choices. add refuses one that
                                       matches no --option. The why goes in --reason.
                [--reason "<why>"] [--ticket <KEY>] [--option <A> --option <B> ...]
                [--owner manager] [--command "<exact command for Alex>"] [--asker <target>] [--approval]
                                       prints the id (D-n). The asker is your own pane unless --asker.
                                       --approval: the answer lets someone file, merge, post, publish or
                                       deploy, so only Alex's panel answers it (set on its own when the
                                       decision or command names one of those)
  hx decide list [--open] [--ticket <KEY>] [--json]
  hx decide show <D-n> [--json]
  hx decide edit <D-n> [--context "<plain words>"] [--suggestion "<answer>" [--reason "<why>"]]
  hx decide answer <D-n> <text> [--more | --final]
                                       from an agent or shell: records Alex's own chat words as a relay
                                       ("relayed by <you>"); refused for an approval decision, which only
                                       the Decisions panel answers. Records it, then sends it to the owner (the asker, or the
                                       manager when the asker's pane is gone). A text that asks for
                                       more ("explain ...", "why ...", ends with "?", or --more) keeps
                                       the decision open as a question: the asker and the manager get
                                       it, and a later answer decides. --final: it is the decision
  hx decide reopen <D-n>               an answer that was a question after all: open again, kept as a question
  hx decide deliver <D-n>              send an answer or question again after a failed delivery
  hx decide withdraw <D-n> --reason "<why it is moot>"
  hx decide link <D-n> <D-m>           mark two decisions as related (both keep their own answer)
  hx decide edit <D-n> --context "<text>"
  The store is ~/.claude/decisions/decisions.jsonl (append-only); --store <file> or HX_DECISIONS uses another.`;

// ---- argv: --option repeats, so decide parses its own ----

const FLAGS = ["json", "open", "more", "final", "approval", "panel"];
const REPEATED = ["option"];

function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    const key = a.slice(2);
    if (FLAGS.includes(key)) { opt[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    if (REPEATED.includes(key)) (opt[key] ??= []).push(value);
    else opt[key] = value;
  }
  return { pos, opt };
}

// ---- the store ----

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// One writer at a time: an id is "last id + 1", so read and append must not interleave.
export function withLock(file, fn) {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const end = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      // A dead writer's lock: rename it away (one stealer wins the rename), then try again.
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
          const aside = `${lock}.${process.pid}.stale`;
          renameSync(lock, aside);
          rmSync(aside, { force: true });
          continue;
        }
      } catch {}
      if (Date.now() > end) throw new Error(`the store is locked (${lock})`);
      sleep(15 + Math.floor(Math.random() * 25));
    }
  }
  try { return fn(); } finally { rmSync(lock, { force: true }); }
}

const read = (file) => fold(existsSync(file) ? readFileSync(file, "utf8") : "");

// Appends the event `make(records)` returns, built from the state under the lock.
function append(make) {
  const file = storePath();
  return withLock(file, () => {
    const event = { ...make(read(file)), at: new Date().toISOString() };
    appendFileSync(file, `${JSON.stringify(event)}\n`);
    return event;
  });
}

const get = (records, id) => {
  const want = String(id ?? "").toUpperCase().replace(/^D?-?(\d+)$/, "D-$1");
  const r = records.find((x) => x.id === want);
  if (!r) throw new Error(`no decision ${id} (hx decide list)`);
  return r;
};

// ---- who answers ----

// The panels run hx from the app, which has no HC_TERMINAL_ID; every agent pane has one. This
// stops a relay or a slip, not a hostile agent: anything that runs as Alex can write the store.
export const fromPanel = (opt) => Boolean(opt.panel) && !process.env.HC_TERMINAL_ID;
export const PANEL_ONLY = "A relay from a manager or agent cannot approve (RPT-5372). Tell Alex it waits in the panel.";

// File, merge, post, publish, deploy: an answer that lets an agent act outside this machine.
const APPROVAL_WORDS = /\b(file|filing|merge|merging|post|posting|publish|deploy|release)\b/i;
const isApproval = (opt, fields) => Boolean(opt.approval) || APPROVAL_WORDS.test(`${fields.decision} ${fields.command ?? ""}`);

function relayer(hx) {
  const own = process.env.HC_TERMINAL_ID;
  if (!own) return "a shell outside herdr";
  try { return hx.displayName(hx.state(), own); } catch { return own; }
}

// ---- delivery ----

export const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Where an answer goes: the manager when it owns the decision, else the asker's pane while an
// agent still runs there, else the manager.
export function route(hx, st, rec) {
  const manager = () => {
    const m = hx.findAgent(st, managerTarget());
    if (!m.agent) throw new Error(`the manager pane (${managerTarget()}) runs no agent`);
    return m.address;
  };
  if (rec.owner === "manager") return { to: manager(), fallback: null };
  const address = rec.asker?.terminal;
  if (!address || !st.hc.has(address)) return { to: manager(), fallback: "the asker's pane is gone" };
  if (hx.wakeIfHibernated(address)) return { to: address, fallback: null };
  const t = st.hc.get(address);
  // Typing the text into a plain shell would run it as a command.
  if (!hx.isAgent({ agent: t.agent, status: t.status })) return { to: manager(), fallback: "the asker's pane runs no agent now" };
  return { to: address, fallback: null };
}

// "explain this more", "why not B?": Alex wants more before he decides.
const asksForMore = (text) => /^(explain|what|why|how|can you|could you|tell me more|need more|more context)\b/i.test(text) || /\?\s*$/.test(text);

function message(rec, note) {
  const head = `Decision ${rec.id} (${rec.ticket ?? "no ticket"}): ${oneLine(rec.decision)}`;
  const relay = rec.relayed_by ? ` (relayed by ${rec.relayed_by} from chat)` : "";
  if (rec.status !== "question") return `${head} -> ${rec.answered_by}${relay}: ${oneLine(rec.answer)}${note}`;
  const q = rec.questions.at(-1);
  return `${head} -> ${q.by} asks before deciding: "${oneLine(q.text)}"${note} The decision stays open. Put the explanation in its context (hx decide edit ${rec.id} --context "...") or tell the manager; Alex then answers in the Decisions panel.`;
}

// Sends the answer (or Alex's question) and records how it went. Never throws: it is already saved.
function deliver(hx, rec) {
  let to = null, fallback = null, error = null, name = null;
  try {
    const st = hx.state();
    ({ to, fallback } = route(hx, st, rec));
    name = hx.displayName(st, to);
    const note = fallback ? ` (for ${rec.asker?.name ?? "the asker"}: ${fallback})` : "";
    // Without HC_TERMINAL_ID hc types the text as is, with no <hc from> tag.
    const { HC_TERMINAL_ID, ...env } = process.env;
    hx.run("hc", ["send", to, message(rec, note)], undefined, env);
    if (rec.status === "question") {
      // The manager hears every question too; the asker's copy is the delivery that counts.
      try {
        const manager = hx.findAgent(st, managerTarget());
        if (manager.agent && manager.address !== to) hx.run("hc", ["send", manager.address, message(rec, ` (copy for the manager; ${name} has it too.)`)], undefined, env);
      } catch {}
    }
  } catch (e) {
    error = oneLine(e.stderr?.toString() || e.message).slice(0, 300);
  }
  return append(() => ({ ev: "delivery", id: rec.id, of: rec.status, to, name, ok: !error, error, fallback }));
}

const deliveryText = (d) => (d.ok ? `sent to ${d.name ?? d.to}${d.fallback ? ` (${d.fallback})` : ""}`
  : `NOT delivered${d.to ? ` to ${d.name ?? d.to}` : ""}: ${d.error}. Retry: hx decide deliver <id>`);

// ---- output ----

const PLAIN_WORDS = 90;
// Why a context reads as technical, for the warning on add and edit. Alex asked (2026-12-08) for
// contexts he can decide from without decoding the code behind them.
export function technicalBits(text) {
  const words = text.split(/\s+/).filter(Boolean);
  const found = (re) => [...new Set(text.match(re) ?? [])].slice(0, 3);
  const bits = [];
  if (words.length > PLAIN_WORDS) bits.push(`${words.length} words (keep it under ${PLAIN_WORDS})`);
  const checks = [
    ["code names", /\b[a-z]+(?:[A-Z][a-z0-9]+){2,}\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+){2,}\b|\b[A-Za-z]\w*\.[A-Z]\w+|\b\w+\(\)/g],
    ["file paths", /(?:^|\s)[~.]?\/[\w.-]+(?:\/[\w.-]+)*|\b[\w./-]+\.(?:cs|ts|js|mjs|json|ya?ml|sql|md|sh|py|html|scss|csproj)\b/g],
    ["commit hashes", /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g],
    ["flags or code", /(?:^|\s)--[a-z][\w-]*|`[^`]+`/g],
  ];
  for (const [name, re] of checks) { const hit = found(re); if (hit.length) bits.push(`${name}: ${hit.map((x) => x.trim()).join(", ")}`); }
  return bits;
}
function warnIfTechnical(id, context) {
  const bits = technicalBits(context);
  if (!bits.length) return;
  process.stderr.write(`hx decide: ${id}'s context reads as technical (${bits.join("; ")}). Alex decides from plain language: say what is going on and what each option means for Alex or the users, in everyday words. Rewrite it with: hx decide edit ${id} --context "..."\n`);
}

// A suggestion is the one answer "Take suggestion" sends. With options it must be one of them;
// without, a list of choices ("A, B or C") is a menu, not an answer.
function checkSuggestion(answer, options) {
  if (options.length && !options.some((o) => o.toLowerCase() === answer.toLowerCase())) {
    throw new Error(`--suggestion "${answer}" is none of the --option values (${options.join(" | ")}). Suggest the one you would pick, word for word; the why goes in --reason`);
  }
  if (!options.length && (/(?:,|\bor\b).*\bor\b|\bor ask\b|^answer\b/i.test(answer) || answer.split(/\s+/).length > 15)) {
    process.stderr.write(`hx decide: the suggestion "${answer}" reads as a list of choices, not one answer. "Take suggestion" sends it as the answer: name the one you would pick, put the why in --reason, and the choices in --option.\n`);
  }
}

const print = (opt, data, text) => process.stdout.write(`${opt.json ? JSON.stringify(data, null, 2) : text}\n`);
const suggestionText = (s) => (s ? `${s.answer}${s.reason ? ` (${s.reason})` : ""}` : "-");

function listText(records) {
  if (!records.length) return "no decisions";
  return groups(records).map((g) => [g.ticket, ...g.rows.map((r) => {
    const state = r.status === "open" ? "open" : r.status === "question" ? `open, ${r.questions.at(-1).by} asked: ${oneLine(r.questions.at(-1).text)}${undelivered(r) ? " [NOT delivered]" : ""}` : r.status === "answered" ? `answered: ${oneLine(r.answer)}${undelivered(r) ? " [NOT delivered]" : ""}` : `withdrawn: ${r.withdrawn_reason}`;
    return `  ${r.id.padEnd(5)} ${oneLine(r.decision)}\n        suggestion: ${suggestionText(r.suggestion)}  |  ${state}  |  ${r.asker?.name ?? "?"}`;
  })].join("\n")).join("\n");
}

function showText(r) {
  return [
    `${r.id}  ${r.status}${r.ticket ? `  ${r.ticket}` : ""}`,
    `Decision:   ${r.decision}`,
    `Context:    ${r.context}`,
    ...(r.options.length ? [`Options:    ${r.options.join(" | ")}`] : []),
    `Suggestion: ${suggestionText(r.suggestion)}`,
    ...(r.command ? [`Command:    ${r.command}`] : []),
    `Asker:      ${r.asker?.name ?? "?"}${r.asker?.terminal ? ` (${r.asker.terminal}${r.asker.space ? `, ${r.asker.space}` : ""})` : ""}; owner: ${r.owner}`,
    `Created:    ${r.created_at}`,
    ...r.questions.map((q) => `Question:   ${q.text}  (${q.by}, ${q.at})`),
    ...(r.approval ? ["Approval:   yes (only the Decisions panel answers it)"] : []),
    ...(r.status === "answered" ? [`Answer:     ${r.answer}  (${r.answered_by}${r.relayed_by ? `, relayed by ${r.relayed_by}` : ""}, ${r.answered_at})`] : []),
    ...(r.status === "withdrawn" ? [`Withdrawn:  ${r.withdrawn_reason}  (${r.answered_at})`] : []),
    ...(r.delivery ? [`Delivery:   ${deliveryText(r.delivery)}`] : []),
    ...(r.links.length ? [`Links:      ${r.links.join(", ")}`] : []),
  ].join("\n");
}

// ---- commands ----

const need = (v, what) => { if (v === undefined || oneLine(v) === "") throw new Error(`missing ${what} (hx help)`); return v; };

// The pane a decision comes from: --asker, else the caller's own. A caller outside herdr still adds.
function askerOf(hx, opt) {
  const own = process.env.HC_TERMINAL_ID;
  if (!opt.asker && !own) return { name: "unknown", terminal: null, space: null };
  const st = hx.state();
  const address = opt.asker ? hx.findAgent(st, opt.asker).address : own;
  const space = hx.where(st, address).space;
  // The workspace (root) the asker works in: panels show only their own workspace's items.
  return { name: hx.displayName(st, address), terminal: address, space: space?.name ?? null, root: space?.root?.id ?? null };
}

export function decide(argv, hx) {
  const { pos, opt } = parse(argv);
  const [sub, ...rest] = pos;
  storeOverride = opt.store ?? null;

  if (sub === "add") {
    const owner = opt.owner ?? "asker";
    if (!["asker", "manager"].includes(owner)) throw new Error("--owner is asker or manager");
    const fields = {
      ticket: opt.ticket ? oneLine(opt.ticket).toUpperCase() : null,
      decision: oneLine(need(opt.decision, "--decision")),
      context: need(opt.context, "--context").trim(),
      options: (opt.option ?? []).map(oneLine).filter(Boolean),
      suggestion: { answer: oneLine(need(opt.suggestion, "--suggestion")), reason: oneLine(opt.reason) },
      command: opt.command?.trim() || null,
      owner, asker: askerOf(hx, opt),
    };
    fields.approval = isApproval(opt, fields);
    checkSuggestion(fields.suggestion.answer, fields.options);
    const e = append((records) => ({ ev: "add", id: nextId(records), ...fields }));
    warnIfTechnical(e.id, fields.context);
    return print(opt, { id: e.id, approval: fields.approval }, fields.approval ? `${e.id} (an approval: only Alex's panel answers it)` : e.id);
  }

  if (sub === "list" || !sub) {
    const ticket = opt.ticket?.toUpperCase();
    const records = read(storePath()).filter((r) => (!opt.open || isOpen(r)) && (!ticket || r.ticket === ticket));
    return print(opt, records, listText(records));
  }

  if (sub === "show") {
    const r = get(read(storePath()), need(rest[0], "an id"));
    return print(opt, r, showText(r));
  }

  if (sub === "answer") {
    const answer = need(rest.slice(1).join(" "), "the answer").trim();
    const panel = fromPanel(opt);
    const relayedBy = panel ? null : relayer(hx);
    const e = append((records) => {
      const r = get(records, need(rest[0], "an id"));
      if (!isOpen(r)) throw new hx.Refused(`${r.id} is already ${r.status}${r.answer ? `: ${oneLine(r.answer)}` : ""}`);
      const more = opt.more || (!opt.final && asksForMore(answer));
      // A relayed question keeps the decision open, so it is safe even for an approval.
      if (r.approval && !panel && !more) throw new hx.Refused(`${r.id} is an approval: only Alex's answer in the Decisions panel counts. ${PANEL_ONLY}`);
      return { ev: "answer", id: r.id, answer, by: "Alex", via: panel ? "panel" : "relay", ...(relayedBy ? { relayed_by: relayedBy } : {}), ...(more ? { more: true } : {}) };
    });
    const d = deliver(hx, get(read(storePath()), e.id));
    return print(opt, { id: e.id, answer, question: Boolean(e.more), delivery: d },
      `${e.more ? `${e.id} stays open with a question (--final makes it the decision)` : `answered ${e.id}`}; ${deliveryText(d)}`);
  }

  if (sub === "reopen") {
    const e = append((records) => {
      const r = get(records, need(rest[0], "an id"));
      if (r.status !== "answered") throw new hx.Refused(`${r.id} is ${r.status}: only an answered decision reopens`);
      return { ev: "reopen", id: r.id };
    });
    return print(opt, { id: e.id }, `${e.id} is open again; its answer is kept as a question`);
  }

  if (sub === "deliver") {
    const r = get(read(storePath()), need(rest[0], "an id"));
    if (r.status !== "answered" && r.status !== "question") throw new hx.Refused(`${r.id} is ${r.status}: nothing to deliver`);
    const d = deliver(hx, r);
    return print(opt, { id: r.id, delivery: d }, `${r.id}: ${deliveryText(d)}`);
  }

  if (sub === "withdraw") {
    const reason = oneLine(need(opt.reason, "--reason"));
    const e = append((records) => {
      const r = get(records, need(rest[0], "an id"));
      if (!isOpen(r)) throw new hx.Refused(`${r.id} is already ${r.status}`);
      return { ev: "withdraw", id: r.id, reason };
    });
    return print(opt, { id: e.id }, `withdrew ${e.id}`);
  }

  if (sub === "link") {
    const e = append((records) => {
      const a = get(records, need(rest[0], "an id")), b = get(records, need(rest[1], "a second id"));
      if (a === b) throw new Error("a decision cannot link to itself");
      return { ev: "link", id: a.id, to: b.id };
    });
    return print(opt, { id: e.id, to: e.to }, `linked ${e.id} and ${e.to}`);
  }

  if (sub === "edit") {
    if (!opt.context && !opt.suggestion) throw new Error("hx decide edit needs --context or --suggestion");
    const context = opt.context?.trim() || undefined;
    const suggestion = opt.suggestion ? { answer: oneLine(opt.suggestion), reason: oneLine(opt.reason) } : undefined;
    const e = append((records) => {
      const r = get(records, need(rest[0], "an id"));
      if (suggestion) checkSuggestion(suggestion.answer, r.options ?? []);
      return { ev: "edit", id: r.id, context, suggestion };
    });
    if (context) warnIfTechnical(e.id, context);
    return print(opt, { id: e.id }, `updated ${[context && "the context", suggestion && "the suggestion"].filter(Boolean).join(" and ")} of ${e.id}`);
  }

  throw new Error(`unknown: hx decide ${sub} (hx help)`);
}
