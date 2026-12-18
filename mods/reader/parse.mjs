#!/usr/bin/env node
// The Reader's transcript parser. Claude Code appends one JSON entry per line to
// ~/.claude/projects/<project>/<session>.jsonl; this reads only what was added since its last run
// (byte offset kept in data/reader/<session>.json), turns entries into display items, and keeps
// this chat's aggregates (decisions, running tasks, touched PRs/tickets/files) with them.
//   node parse.mjs <sessionId> [--full]
//   -> { session, title, reset, items: [...], agg, waiting }
// --full returns the kept tail of items too (a Reader that just opened). The mod runs it through
// exec: readTextFile caps at 1 MiB and transcripts grow past that.

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageSize } from "./pics.js";

const PROJECTS = join(homedir(), ".claude", "projects");
const STATE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "reader");
const VERSION = 15; // bump when items change shape: older state is parsed again from the start
const KEEP = 400; // items kept for a Reader that opens late
const CHUNK = 8 * 2 ** 20; // read at most this much per run, so a huge first read stays under exec's limits
const HEAD = 6; // tool result lines shown before folding
const LINE = 200;
const DECISIONS = 30;
const CALLS = 8; // started tool calls with no result yet, kept for a permission prompt
const IMG_DIR = join(STATE_DIR, "img");
const IMG_KEEP = 600; // newest image files kept in IMG_DIR
const IMG_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

const TICKET = /(?<![A-Za-z0-9-])([A-Z][A-Z0-9]+-\d+)(?![A-Za-z0-9])/g;
const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;
const PR_REF = /(?<![\w./-])([A-Za-z][\w.-]*[A-Za-z0-9])#(\d+)\b/g;
const PRS = 150; // PRs kept per chat (the sidebar shows the last 12; message text links to all)
const GH_ORG = "ripplepoint"; // the owner of a repo named without a URL (as in mods/tasks/data.js)
let repos = null;
const localRepos = () => (repos ??= new Set(["Desktop/dev", "dev"].flatMap((d) => { try { return readdirSync(join(homedir(), d)); } catch { return []; } })));
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

const [sessionId, ...flags] = process.argv.slice(2);
if (!sessionId || !/^[\w-]+$/.test(sessionId)) { console.log(JSON.stringify({ error: "usage: parse.mjs <sessionId> [--full]" })); process.exit(0); }
const full = flags.includes("--full");

// The newest copy: a session resumed from another folder (or a copied ~/.claude) leaves a stale twin.
function findTranscript(id) {
  if (!existsSync(PROJECTS)) return null;
  let best = null, at = -1;
  for (const dir of readdirSync(PROJECTS)) {
    const p = join(PROJECTS, dir, `${id}.jsonl`);
    const t = existsSync(p) ? statSync(p).mtimeMs : -1;
    if (t > at) { best = p; at = t; }
  }
  return best;
}

const statePath = join(STATE_DIR, `${sessionId}.json`);
const fresh = () => ({
  version: VERSION, offset: 0, title: null, items: [],
  agg: { decisions: [], running: {}, prs: {}, tickets: [], files: [] },
  lastQuestion: null, pendingAsk: null, toolNames: {}, bgTools: {},
});
let state = fresh();
let unreadable = false; // a state file that will not parse: start over and say so (reset), not as new lines
try { const s = JSON.parse(readFileSync(statePath, "utf8")); if (s.version === VERSION) state = s; } catch { unreadable = existsSync(statePath); }

const path = findTranscript(sessionId);
if (!path) { console.log(JSON.stringify({ session: sessionId, missing: true })); process.exit(0); }
const size = statSync(path).size;
let reset = unreadable;
if (size < state.offset || (state.path && state.path !== path)) { state = fresh(); reset = true; } // rewritten, truncated or moved: start over
state.path = path;
const start = state.offset; // the Reader compares it with where it stopped: another run may have read the lines between

// ---- entries to items ----

function push(item) { items.push(item); }
// An image block as a file the Reader can draw: { p, w, h }, p relative to the app folder, w and h
// its pixel size (the Reader lays the row out before the picture loads). Base64 is written once
// (named by its hash) and never goes into an item, the state file or stdout.
let imagesWritten = 0;
function savePic(block) {
  const s = block?.source;
  if (s?.type !== "base64" || typeof s.data !== "string" || !s.data) return null;
  const name = `${createHash("sha1").update(s.data).digest("hex").slice(0, 20)}.${IMG_EXT[s.media_type] ?? "png"}`;
  const file = join(IMG_DIR, name);
  const head = Buffer.from(s.data.slice(0, 87384), "base64"); // 64 KiB holds any header we read
  if (!existsSync(file)) {
    mkdirSync(IMG_DIR, { recursive: true });
    writeFileSync(file, Buffer.from(s.data, "base64"));
    imagesWritten++;
  }
  return { p: `data/reader/img/${name}`, ...imageSize(head) };
}
const picsOf = (blocks) => (Array.isArray(blocks) ? blocks.filter((b) => b?.type === "image").map(savePic).filter(Boolean).slice(0, 8) : []);
// A picture named by its path (a pasted file): its size from the file's first bytes, when readable.
function picAt(path) {
  try {
    const fd = openSync(path, "r");
    try { const b = Buffer.alloc(65536); const n = readSync(fd, b, 0, b.length, 0); return { p: path, ...imageSize(b.subarray(0, n)) }; } finally { closeSync(fd); }
  } catch { return { p: path }; }
}
function pruneImages() {
  const files = readdirSync(IMG_DIR).map((f) => ({ f, at: statSync(join(IMG_DIR, f)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const { f } of files.slice(IMG_KEEP)) unlinkSync(join(IMG_DIR, f));
}
// The newest user message of this run, when it carries pasted images ("[Image #1]").
function imageMessage() { const u = items.findLast((x) => x.k === "user"); return u && /\[Image #\d+\]/.test(u.text) ? u : null; }
const short = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "");
const addUnique = (list, v, max = 60) => { if (v && !list.includes(v)) { list.push(v); if (list.length > max) list.shift(); } };

// A PR mentioned again moves to the end: the sidebar shows the last few.
function notePr(url, repo, number) {
  delete state.agg.prs[url];
  state.agg.prs[url] = { repo, number, url };
  const keys = Object.keys(state.agg.prs);
  if (keys.length > PRS) delete state.agg.prs[keys[0]];
}

function touch(text) {
  for (const m of String(text).matchAll(TICKET)) if (!/^(UTF|ISO|SHA|RFC|TLS|HTTP|CVE)-/.test(m[1])) addUnique(state.agg.tickets, m[1]);
  for (const m of String(text).matchAll(PR_URL)) {
    notePr(m[0], m[2], Number(m[3]));
    (state.owners ??= {})[m[2]] = m[1];
  }
  // Agents mostly write "RP_25_Backend#1678", not the URL. Only names of known repos count (a
  // folder in ~/Desktop/dev or a repo seen in a URL), so "BE#1671" or "step#2" stay out.
  for (const m of String(text).matchAll(PR_REF)) {
    const owner = state.owners?.[m[1]] ?? (localRepos().has(m[1]) ? GH_ORG : null);
    if (!owner) continue;
    notePr(`https://github.com/${owner}/${m[1]}/pull/${m[2]}`, m[1], Number(m[2]));
  }
}

// The open question a reply ends on, if any:
//   { text, numbered: [{ n, q, options: [{ n, label }] }] }
// Numbered questions are "1. ...?" lines, or "1. topic:" lines followed by their own options
// ("- 1: do both", "- 2: ship #408 only"), as agents write them; a reply counts as asking when
// its last line ends with "?" or it holds at least one such numbered question.
function lastQuestionOf(text) {
  const lines = text.trim().split("\n");
  const clean = (s) => s.replace(/\*\*/g, "").trim();
  const numbered = [];
  for (const raw of lines) {
    const item = raw.match(/^\s{0,1}\**(\d+)[.)]\**\s+(.+)$/);
    const option = raw.match(/^\s+[-*]\s*\**(\d+)[:.)]\**\s+(.+)$/);
    if (option && numbered.length) { numbered[numbered.length - 1].options.push({ n: Number(option[1]), label: short(clean(option[2]), 140) }); continue; }
    if (item) numbered.push({ n: Number(item[1]), q: short(clean(item[2]), 200), options: [] });
  }
  const asking = numbered.filter((x) => x.options.length >= 2 || x.q.includes("?"));
  const last = clean(lines.filter((l) => l.trim()).pop() ?? "");
  const endsAsking = /\?\s*$/.test(last);
  // "One answer is still open:" then "1. option" "2. option" at the end: one question, numbered options.
  // The intro must ask for a decision; "The rest of the queue, in order:" is a list, not a choice.
  const decides = /\b(open|choose|pick|options?|choices?|which|prefer|want|decide|either|ways|approaches)\b/i;
  if (!endsAsking && !asking.length) {
    const kept = lines.map((l) => l.trimEnd()).filter((l) => l.trim());
    let i = kept.length;
    while (i > 0 && /^\s{0,1}\**\d+[.)]\**\s+/.test(kept[i - 1])) i--;
    const opts = kept.slice(i).map((l) => l.match(/^\s{0,1}\**(\d+)[.)]\**\s+(.+)$/)).filter(Boolean);
    const intro = clean(kept[i - 1] ?? "");
    if (opts.length >= 2 && /:\s*$/.test(intro) && decides.test(intro)) {
      const q = short(intro.replace(/:\s*$/, ""), 200);
      return { text: q, single: true, numbered: [{ n: 1, q, options: opts.map((m) => ({ n: Number(m[1]), label: short(clean(m[2]), 140) })) }] };
    }
    return null;
  }
  const sentence = last.replace(/^([-*]|\d+[.)])\s+/, "").split(/(?<=[.!])\s+/).filter((s) => s.includes("?")).pop() ?? last;
  const numberedOut = asking.length >= 2 || asking.some((x) => x.options.length) ? asking : [];
  // "Which one do you want, or both?" is no yes/no question: offer the reply's last numbered list
  // (each item's bold lead, else its start), plus "Both" when the question names it.
  if (endsAsking && !numberedOut.length && /^(which|what|how|where|who|when|why)\b|\bor\b/i.test(sentence)) {
    const items = lines.map((l) => l.match(/^\**(\d+)[.)]\**\s+(.+)$/)).filter(Boolean);
    const from = items.map((m) => m[1]).lastIndexOf("1");
    // Only a list right above the question answers it; one with other text between is a plan or a summary.
    const qAt = lines.findLastIndex((l) => l.trim());
    const listEnd = lines.findLastIndex((l, i) => i < qAt && /^\**\d+[.)]\**\s+/.test(l));
    const adjacent = listEnd >= 0 && lines.slice(listEnd + 1, qAt).every((l) => !l.trim() || /^\s/.test(l));
    const list = from >= 0 && adjacent ? items.slice(from) : [];
    const choices = list.length >= 2 ? list.map((m) => {
      const lead = m[2].match(/^\*\*(.+?)\*\*/)?.[1];
      return { n: Number(m[1]), send: m[1], label: short(clean(lead ?? m[2]).replace(/[.:]$/, ""), 140) };
    }) : [];
    if (choices.length && /\bboth\b/i.test(sentence)) choices.push({ n: choices.length + 1, send: "both", label: "Both" });
    return { text: short(sentence, 240), open: true, choices, numbered: [] };
  }
  return { text: short(endsAsking ? sentence : asking[0].q, 240), numbered: numberedOut };
}

// Every question in a reply, wherever it sits: [{ text, at, last }]. Code (fenced or inline),
// URLs, link targets, quoted text and quoted lines are not the agent asking, so they never count. `last` marks
// a question on the reply's last line; any other one is asked mid-reply.
function questionsOf(text) {
  const lines = String(text).replace(/\r/g, "").split("\n");
  const end = lines.findLastIndex((l) => l.trim());
  const found = [];
  let fence = null;
  lines.forEach((raw, at) => {
    const mark = raw.match(/^\s*(`{3,}|~{3,})/);
    if (mark) { if (!fence) fence = mark[1]; else if (mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null; return; }
    if (fence || /^\s*>/.test(raw)) return;
    const line = raw
      .replace(/`[^`\n]*`/g, " ")
      .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g, " ")
      .replace(/\]\([^)\s]*\)/g, "]")
      .replace(/\b(?:https?|file):\/\/\S+/g, " ")
      .replace(/^\s*\|\s*|\s*\|\s*$/g, "")
      .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/, "")
      .replace(/\*\*|__/g, "")
      .trim();
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      const q = s.replace(/^[|\s]+/, "").trim();
      if (/\?["')\]*_]*$/.test(q) && /[A-Za-z]/.test(q)) found.push({ text: short(q, 240), at, last: at === end });
    }
  });
  return found;
}

// The reply-shape markers (CLAUDE.md "Reply shape"): ASK when it asks anything, NEXT for its
// "NEXT: <step>" line, DONE when its first line opens with "Done". `mid` counts questions asked
// before the last line, which the shape rule forbids.
function replyShape(text) {
  const questions = questionsOf(text);
  const lines = String(text).split("\n").map((l) => l.replace(/\*\*|__/g, "").trim()).filter(Boolean);
  const next = lines.map((l) => l.match(/^NEXT:\s*(.+)$/i)?.[1]).filter(Boolean).pop() ?? null;
  const done = /^done\b/i.test(lines[0] ?? "");
  if (!questions.length && !next && !done) return null;
  return { questions, mid: questions.filter((q) => !q.last).length, next: next && short(next, 240), done };
}

// What the reply leaves open for Alex: lastQuestionOf's answer, else its last mid-reply question.
// `all` lists every question, so none is lost below the fold.
function waitingOf(text, shape = replyShape(text)) {
  const all = shape?.questions ?? [];
  const q = lastQuestionOf(text);
  // lastQuestionOf reads code and quotes too: a "?" that only sits there asks nothing.
  if (q && !(all.length === 0 && /\?\W*$/.test(q.text))) return { ...q, all };
  return all.length ? { text: all.at(-1).text, open: true, choices: [], numbered: [], all } : null;
}

function toolSummary(name, input = {}) {
  if (name === "Bash" || name === "PowerShell") return { label: input.description || short(input.command, 120), detail: String(input.command ?? "").slice(0, 20000) }; // whole command: the Reader copies it and shows all of it
  if (["Edit", "Write", "Read", "NotebookEdit"].includes(name)) return { label: input.file_path ?? "", file: input.file_path };
  if (name === "Grep" || name === "Glob") return { label: short(input.pattern, 120) };
  if (name === "Agent") return { label: `${input.subagent_type ?? "agent"}: ${short(input.description ?? input.prompt, 100)}` };
  if (name === "Skill") return { label: input.skill ?? "" };
  if (name === "AskUserQuestion") return { label: short(input.questions?.[0]?.question, 120) };
  // Any other tool (an MCP call): its whole input, so a permission prompt can show what it sends.
  return { label: short(JSON.stringify(input), 120), detail: JSON.stringify(input, null, 2).slice(0, 8000), input: true };
}

function take(line) {
  let e;
  try { e = JSON.parse(line); } catch { return; }
  const t = e.timestamp ?? null;
  if (e.type === "custom-title" && e.customTitle) state.title = e.customTitle;
  else if (e.type === "ai-title" && e.aiTitle && !state.title) state.title = e.aiTitle;
  if (e.type === "pr-link" && e.prUrl) { notePr(e.prUrl, (e.prRepository ?? "").split("/").pop(), e.prNumber); return; }
  if (e.type === "permission-mode" && e.permissionMode) state.mode = e.permissionMode;
  // A tool call about to run. While its permission prompt waits, this is the only entry that
  // holds the call (the assistant message is written later), so the Reader shows it from here.
  if (e.type === "call-started" && e.toolUseId && e.name) {
    const calls = (state.calls ??= {});
    calls[e.toolUseId] = { id: e.toolUseId, name: e.name, t, ...toolSummary(e.name, e.input ?? {}) };
    for (const id of Object.keys(calls).slice(0, -CALLS)) delete calls[id];
    return;
  }
  if (e.version) state.cc = e.version;
  if (e.cwd) state.cwd = e.cwd;
  if (e.type === "cost-state") {
    state.cost = { usd: e.totalCostUSD ?? 0, api: e.totalAPIDuration ?? 0, wall: e.totalDuration ?? 0, added: e.totalLinesAdded ?? 0, removed: e.totalLinesRemoved ?? 0 };
    return;
  }
  if (e.type === "system") {
    if (e.subtype === "local_command" && typeof e.content === "string") { localCommand(e.content, t); return; }
    if (e.subtype === "compact_boundary") push({ k: "sys", kind: "compact", t, text: `Conversation compacted · ${Math.round((e.compactMetadata?.preTokens ?? 0) / 1000)}k tokens · ${e.compactMetadata?.trigger ?? ""}` });
    else if (e.subtype === "away_summary" && e.content) push({ k: "recap", t, text: String(e.content).replace(/\s*\(disable recaps in \/config\)\s*$/, "") });
    return;
  }
  // A background task's end reaches the transcript as a queued notification (a queue-operation or
  // a queued_command attachment), not as a chat message: read it there, once per task.
  const queued = typeof e.content === "string" ? e.content : typeof e.attachment?.prompt === "string" ? e.attachment.prompt : null;
  if (queued && queued.includes("<task-notification>")) { taskDone(queued, t); return; }
  if (e.isSidechain) return; // a subagent's own steps live in its own file
  // A message sent while Claude works is queued and handed over mid-turn. It reaches the
  // transcript only as this attachment, never as a user message.
  if (e.type === "attachment" && e.attachment?.type === "queued_command" && e.attachment.commandMode === "prompt") {
    const p = e.attachment.prompt;
    const text = (typeof p === "string" ? p : Array.isArray(p) ? p.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "").trim();
    const pics = e.attachment.inlinedImagePaths?.length ? e.attachment.inlinedImagePaths.slice(0, 8).map(picAt) : picsOf(p);
    if (!text && !pics.length) return;
    const peer = text.match(/^<hc from="([^"]*)"(?:\s+reach=(?:'([^']*)'|"([^"]*)"))?>([\s\S]*?)<\/hc>$/);
    if (peer) push({ k: "peer", t, from: peer[1], reach: peer[2] ?? peer[3] ?? null, text: peer[4].trim() });
    else push({ k: "user", t, text: text || "[image]", queued: true, ...(pics.length ? { pics } : {}) });
    touch(peer ? peer[4] : text);
    return;
  }
  const content = e.message?.content;
  if (e.type === "assistant") {
    // The context size, as the status line shows it: everything the last turn sent the model.
    const u = e.message?.usage;
    if (u && e.message.model !== "<synthetic>") {
      state.model = e.message.model;
      state.ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    }
    for (const c of Array.isArray(content) ? content : []) {
      if (c.type === "text" && c.text?.trim()) {
        const shape = replyShape(c.text);
        push({ k: "asst", t, text: c.text, ...(shape ? { shape } : {}) });
        touch(c.text);
        state.lastQuestion = waitingOf(c.text, shape);
      } else if (c.type === "tool_use") {
        if (c.name === "Skill" && c.input?.skill) state.skill = { name: `/${c.input.skill}`, t };
        state.toolNames[c.id] = c.name;
        const s = toolSummary(c.name, c.input);
        if (s.file && (c.name === "Edit" || c.name === "Write" || c.name === "NotebookEdit")) addUnique(state.agg.files, s.file);
        if (c.name === "AskUserQuestion") {
          state.pendingAsk = { id: c.id, t, questions: (c.input?.questions ?? []).map((q) => ({ header: q.header, question: q.question, multi: Boolean(q.multiSelect), options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })) })) };
          push({ k: "ask", t, id: c.id, questions: state.pendingAsk.questions });
        } else push({ k: "tool", t, id: c.id, name: c.name, ...s });
        if ((c.name === "Bash" || c.name === "PowerShell") && c.input?.run_in_background) state.bgTools[c.id] = s.label;
      }
    }
    return;
  }
  // A pasted image: the message says "[Image #1]", and a meta entry beside it names the file.
  if (e.type === "user" && e.isMeta && Array.isArray(content)) {
    const paths = content.map((c) => c?.text?.match(/^\[Image: source: (.+)\]$/)?.[1]).filter(Boolean);
    const last = paths.length ? imageMessage() : null;
    // The message's own image blocks were saved already: the source file would show them twice.
    if (last && !last.inlined) last.pics = [...(last.pics ?? []), ...paths.map(picAt)].slice(0, 8);
  }
  // /context writes a markdown copy of its output as a hidden message right after the command.
  if (e.type === "user" && e.isMeta && typeof content === "string" && content.startsWith("## ")) {
    const row = lastLocal();
    if (row && !row.md) { row.md = content.slice(0, 12000); patched ||= !items.includes(row); }
  }
  if (e.type !== "user" || e.isMeta) return;
  if (e.isCompactSummary) { push({ k: "sys", kind: "summary", t, text: short(textOf(content), 4000) }); return; }
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  const before = items.length;
  const pasted = picsOf(blocks);
  for (const c of blocks) {
    if (c.type === "tool_result") {
      if (state.calls) delete state.calls[c.tool_use_id];
      const raw = typeof c.content === "string" ? c.content : textOf(c.content);
      const text = raw.replace(REMINDER, "").trim();
      const name = state.toolNames[c.tool_use_id];
      const lines = text.split("\n");
      const pics = picsOf(c.content);
      const image = pics.length > 0 || (Array.isArray(c.content) && c.content.some((x) => x?.type === "image"));
      if (name === "AskUserQuestion" && state.pendingAsk?.id === c.tool_use_id) {
        const answers = [...text.matchAll(/"([^"]+)"="([^"]*)"/g)].map((m) => ({ q: m[1], a: m[2] }));
        push({ k: "answer", t, id: c.tool_use_id, text: answers.length ? answers.map((x) => x.a).join("; ") : short(text, 300) });
        for (const x of answers.length ? answers : [{ q: state.pendingAsk.questions[0]?.question, a: short(text, 120) }]) decide(t, x.q, x.a);
        state.pendingAsk = null;
        continue;
      }
      const bg = text.match(/running in background with ID: (\w+)/);
      if (bg && !state.done?.[bg[1]]) state.agg.running[bg[1]] = { label: state.bgTools[c.tool_use_id] ?? "background task", at: t };
      touch(text);
      push({ k: "result", t, id: c.tool_use_id, err: Boolean(c.is_error), image, ...(pics.length ? { pics } : {}), head: lines.slice(0, HEAD).map((l) => l.slice(0, LINE)), more: Math.max(0, lines.length - HEAD) });
      continue;
    }
    if (c.type === "image") continue; // drawn on this entry's message, below
    if (c.type !== "text" || !c.text) continue;
    let text = c.text.replace(REMINDER, "").trim();
    if (!text) continue;
    // Text Alex pasted (often another agent's message): unwrap it; his own words after it stay his.
    const paste = text.match(/^<pasted_content[^>]*>\s*([\s\S]*?)\s*<\/pasted_content[^>]*>\s*([\s\S]*)$/);
    if (paste) {
      const inner = paste[1].match(/^<hc from="([^"]*)"(?:\s+reach=(?:'([^']*)'|"([^"]*)"))?>([\s\S]*?)<\/hc>$/);
      if (inner) {
        push({ k: "peer", t, from: inner[1], reach: inner[2] ?? inner[3] ?? null, text: inner[4].trim(), pasted: true });
        state.skill = null;
        touch(inner[4]);
        if (!paste[2].trim()) continue;
        text = paste[2].trim();
      } else text = [paste[1], paste[2]].filter((x) => x.trim()).join("\n\n");
    }
    if (text.includes("<task-notification>")) { taskDone(text, t); continue; }
    const cmd = text.match(/<command-name>\/?([^<]+)<\/command-name>/);
    if (cmd) {
      const name = `/${cmd[1].replace(/^\//, "").trim()}`;
      const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim() ?? "";
      push({ k: "sys", kind: "cmd", t, text: args ? `${name} ${short(args, 400)}` : name, name, args: short(args, 400) });
      state.skill = { name, t };
      continue;
    }
    if (/^<local-command|^<bash-(stdout|stderr|input)>/.test(text)) continue;
    if (/^\[Request interrupted/.test(text)) { push({ k: "sys", kind: "interrupt", t, text: "You stopped this turn" }); continue; }
    const peer = text.match(/^<hc from="([^"]*)"(?:\s+reach=(?:'([^']*)'|"([^"]*)"))?>([\s\S]*?)<\/hc>$/);
    if (peer) { push({ k: "peer", t, from: peer[1], reach: peer[2] ?? peer[3] ?? null, text: peer[4].trim() }); state.skill = null; touch(peer[4]); continue; }
    if (/^This session is being continued from a previous conversation/.test(text)) { push({ k: "sys", kind: "summary", t, text: short(text, 4000) }); continue; }
    push({ k: "user", t, text });
    state.skill = null; // a new turn: the last turn's skill is over
    touch(text);
    if (state.lastQuestion) decide(t, state.lastQuestion.text, short(text, 160));
    state.lastQuestion = null;
  }
  if (pasted.length) {
    // A tool's image can sit beside its tool_result block rather than inside it.
    const own = items.slice(before).findLast((x) => x.k === "user" || x.k === "result");
    if (own) Object.assign(own, { pics: [...(own.pics ?? []), ...pasted].slice(0, 8), inlined: true, ...(own.k === "result" ? { image: true } : {}) });
    else push({ k: "user", t, text: "[image]", pics: pasted, inlined: true });
  }
}

// A command Claude Code runs itself (/context, /model, /memory): its name, then its output as a
// second entry, which can come much later (a dialog writes its line when it closes).
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
function lastLocal() {
  const row = items.findLast((x) => x.k !== "result") ?? state.items.findLast((x) => x.k !== "result");
  return row?.kind === "cmd" && row.local ? row : null;
}
function localCommand(text, t) {
  const cmd = text.match(/<command-name>\/?([^<]+)<\/command-name>/);
  if (cmd) {
    const name = `/${cmd[1].trim()}`;
    const args = short(text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim() ?? "", 400);
    push({ k: "sys", kind: "cmd", t, text: args ? `${name} ${args}` : name, name, args, local: true });
    return;
  }
  const out = text.match(/<local-command-(?:stdout|stderr)>([\s\S]*?)(?:<\/local-command-(?:stdout|stderr)>|$)/)?.[1];
  const row = lastLocal();
  if (out === undefined || !row || row.out) return;
  row.out = out.replace(ANSI, "").trim().slice(0, 3000);
  patched ||= !items.includes(row);
}

// One background task ended: drop it from Running and say so once (its notification can show up
// as a queue entry, an attachment and a message for the same task).
function taskDone(text, t) {
  const note = text.match(/<task-notification>[\s\S]*?<task-id>([^<]+)<\/task-id>/);
  if (!note) return;
  const id = note[1];
  state.done ??= {};
  if (state.done[id]) return;
  state.done[id] = true;
  const status = text.match(/<status>([^<]*)<\/status>/)?.[1] ?? "";
  const summary = text.match(/<summary>([^<]*)<\/summary>/)?.[1];
  delete state.agg.running[id];
  push({ k: "sys", kind: "task", t, ok: !/fail|error|killed/i.test(status), text: short(summary ?? `Background task ${status || "finished"}`, 200) });
}

function decide(t, q, a) {
  state.agg.decisions.push({ t, q: short(q, 160), a: short(a, 160) });
  if (state.agg.decisions.length > DECISIONS) state.agg.decisions.shift();
}

// ---- read the new complete lines ----
const items = [];
let patched = false; // a row sent in an earlier run changed: answer with the whole tail
const fd = openSync(path, "r");
try {
  let chunk = CHUNK;
  while (state.offset < size) {
    const len = Math.min(chunk, size - state.offset);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, state.offset);
    const end = buf.lastIndexOf(0x0a);
    // One line longer than the chunk (a big image) is read whole on a wider pass, not skipped forever.
    if (end < 0 && len === chunk && chunk < 16 * CHUNK) { chunk *= 2; continue; }
    if (end < 0) break; // a line still being written
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) if (line.trim()) take(line);
    state.offset += end + 1;
  }
} finally { closeSync(fd); }
if (imagesWritten) try { pruneImages(); } catch { /* a missing or busy file: next run */ }

// ---- keep and answer ----
state.items = state.items.concat(items).slice(-KEEP);
mkdirSync(STATE_DIR, { recursive: true });
writeFileSync(`${statePath}.${process.pid}.tmp`, JSON.stringify(state));
renameSync(`${statePath}.${process.pid}.tmp`, statePath); // a run starting now never reads a half-written file
console.log(JSON.stringify({
  session: sessionId, title: state.title, reset, path, start, offset: state.offset, model: state.model ?? null, ctx: state.ctx ?? null,
  items: full || reset || patched ? state.items : items,
  replaced: full || reset || patched,
  agg: state.agg,
  waiting: { question: state.lastQuestion, ask: state.pendingAsk, calls: Object.values(state.calls ?? {}) },
  skill: state.skill ?? null,
  cost: state.cost ?? null, mode: state.mode ?? null, cc: state.cc ?? null, cwd: state.cwd ?? null,
}));
