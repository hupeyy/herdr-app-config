// The Reader: stands in for a Claude pane's terminal. It zooms over the terminal and shows the
// chat with colors by meaning (tickets, PRs, paths, commands, pass/fail), folds tool output,
// docks Claude's open question with one-tap answers, mirrors terminal prompts (permissions,
// multiple choice) with key buttons, and has its own message box. It reads the transcript
// (parse.mjs) and types into the terminal (hx send, hc keys): no model tokens of its own.
//
// Two roles, by props:
//   { terminal }  the Reader for that Claude terminal (a pane opened with pane.split).
//   { auto: true } an invisible layout block: opens a Reader beside each Claude pane of the shown
//                  tab once per terminal (shared "reader.opened"), then gives focus back.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextareaState, Textarea, TextView } from "gpui-base";
import { exec, appHome, home, readTextFile, theme, props, panes, terminals, focused, spaces, shared, setShared, run, watchFolder, checking } from "herdr";
import { platform } from "process";
import { NAMES } from "./pokemon-names.js"; // a copy: mods cannot import each other
import { fitPic, picOf, PIC_PAD } from "./pics.js";

const DRAFTS = "reader.drafts"; // { terminal: text } unsent text, kept across a mod reload
const SETTLED = "reader.settled"; // { reader pane: ms } panes that had their first zoom and focus
const CARDS = "reader.cards"; // { session: [{ name, t, data }] } cards the Reader builds for dialog commands
// Claude Code writes nothing to the transcript for these: each opens a dialog in the terminal.
const DIALOGS = new Set(["/usage", "/cost", "/status", "/mcp", "/help"]);
const FOLLOW = "reader.follow"; // { terminal: false } chats with Follow turned off (kept across a reload)
// A terminal label, so a Reader you closed stays closed. Not shared state keyed by address: hc
// reuses addresses after a restart, and a new terminal then looked like one you had closed.
const OPENED = "reader.opened";
const ASKS = "reader.asks"; // terminal label: questions the agent's last reply left open (noteAsks)
const SHOWN = 40; // items drawn before "Show earlier"; each word is an element, so keep this small
const LONG = 2400; // reply characters drawn before "Show more"
// Words drawn in full color per frame. Every word is an element and herdr stops a render that
// runs too long ("interrupted"), so older messages past this budget draw as one line each.
const WORD_BUDGET = 2500;
const RENDER_MS = 30; // time for full-color messages per frame; herdr interrupts slow renders
const wordsIn = (it) => String(it.text ?? "").split(/\s+/).length;
const COMMANDS = new Map(); // cwd -> { list, at, loading }: the "/" menu's commands, shared by all Readers
const BASH_PINK = "#fd5db1"; // Claude Code's bash mode colour; the theme's magenta is too close to the accent
const POLL_MS = 15000; // fallback when the folder watch misses a write
const LOAD_STUCK_MS = 90000; // a load still running after this (exec's own timeout is 60 s) no longer blocks the next
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const base = (p) => String(p).split(/[\\/]/).pop();
// A Claude pane: the agent reports itself, or its terminal carries the session label
// (herdr-resume sets it, and keeps it while the pane sleeps).
const isClaude = (p, sessions) => p.terminal && (p.app === "claude-code" || /claude/i.test(p.program?.name ?? "") || sessions.has(p.terminal));

// ---- inline text: words in a wrapping row, each kind of token in its own color ----

// One pass over the text. Order matters: code and links first so what is inside them stays plain.
const TOKEN = new RegExp([
  "(`[^`\\n]+`)", // 1 code
  "(\\*\\*[^*\\n]+\\*\\*)", // 2 bold
  "(\\[[^\\]\\n]+\\]\\((?:https?|file):[^)\\s]+\\))", // 3 markdown link
  "(https?:\\/\\/[^\\s)>\\]]+)", // 4 url
  "((?<![A-Za-z0-9-])[A-Z][A-Z0-9]+-\\d+(?![A-Za-z0-9]))", // 5 ticket
  "((?<![\\w#])(?:[A-Za-z][\\w.-]*)?#\\d{2,5}\\b)", // 6 PR
  "((?:[A-Za-z]:)?(?:[\\w.~-]+[\\\\/])+[\\w.-]+\\.[A-Za-z]{1,6}(?::\\d+)?)", // 7 path
  "\\b(passed|passes|green|succeeded|success|merged|fixed|done|clean|ok|OK)\\b", // 8 good
  "\\b(failed|fails|failing|red|errors?|broken|refused|denied|blocked|timed out)\\b", // 9 bad
  "\\b(\\d+(?:\\.\\d+)?\\s?(?:GB|MB|KB|ms|min|s)\\b|\\d{1,2}:\\d{2}(?::\\d{2})?\\b)", // 10 number
].join("|"), "g");

// Tokenizing is the costly part of a redraw (the regex runs in herdr's QuickJS), and the same
// texts are drawn again on every change, so results are kept by text.
const TOKEN_CACHE = new Map();
const KINDS = ["", "code", "bold", "link", "url", "ticket", "pr", "path", "good", "bad", "num"];
// "claude-opus-5-5" -> "Opus 5.5"; other ids show as they are.
function modelName(id) {
  const m = String(id).match(/^claude-([a-z]+)-(\d+)-(\d+)/);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : String(id);
}

function tokens(text) {
  const hit = TOKEN_CACHE.get(text);
  if (hit) return hit;
  const out = tokenize(text);
  if (TOKEN_CACHE.size > 3000) TOKEN_CACHE.clear();
  TOKEN_CACHE.set(text, out);
  return out;
}

function tokenize(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    const i = m.findIndex((g, j) => j > 0 && g !== undefined);
    out.push({ kind: KINDS[i], text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

// A prompt Claude draws in the terminal (a permission, a multi-select): its question, the lines
// just above it, its numbered options with the one the cursor is on, and the keys its footer
// offers ("Esc to cancel · Tab to amend"). Null when the screen holds no numbered options.
const OPTION = /^\s*([\u276f\u203a>])?\s*(\d+)\.\s+(.+?)\s*$/;
const BOX = /^\[([ xX\u2713\u2714])\]\s+(.*)$/; // a multi-select option: "[ ] Label", "[\u2714] Label"
const ACTION = /^\s*([\u276f\u203a>])?\s+(Next|Submit)\s*$/; // the unnumbered row that ends a multi-select
const CHIP = /([\u2610\u2612\u2611\u2714])\s+(.+?)(?=\s{2,}|$)/g;
// Splits markdown at its fenced code blocks: [{ md } | { code, lang, indent }]. The code is the
// block's own text: no fence lines, no language tag, no list indentation. A fence left open
// (a cut message) runs to the end.
function codeBlocks(text) {
  const parts = [];
  let md = [];
  let block = null;
  const flush = () => { if (md.join("\n").trim()) parts.push({ md: md.join("\n") }); md = []; };
  for (const line of text.split("\n")) {
    if (block) {
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === block.mark[0] && close[1].length >= block.mark.length) { parts.push({ code: block.lines.join("\n"), lang: block.lang, indent: block.indent }); block = null; continue; }
      block.lines.push(line.slice(0, block.indent).trim() ? line : line.slice(block.indent));
      continue;
    }
    const open = line.match(/^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/);
    if (open) { flush(); block = { indent: open[1].length, mark: open[2], lang: open[3], lines: [] }; continue; }
    md.push(line);
  }
  if (block) parts.push({ code: block.lines.join("\n"), lang: block.lang, indent: block.indent });
  flush();
  return parts.length ? parts : [{ md: text }];
}

// What a message's Copy puts on the clipboard: code fence lines (```bash) dropped and inline
// `code` unwrapped. Backticks inside a fenced block stay: they are the script's own (bash `cmd`).
function plainCopy(text) {
  let fenced = false;
  return String(text ?? "").split("\n").flatMap((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return []; }
    return [fenced ? line : line.replace(/`([^`\n]+)`/g, "$1")];
  }).join("\n");
}

function readPrompt(lines, full = lines) {
  if (!lines?.length) return null;
  let end = lines.length - 1;
  while (end >= 0 && !OPTION.test(lines[end])) end--;
  if (end < 0) return readBarePrompt(full);
  // Walk up from the last option. Deeper-indented lines under an option are its wrapped tail or,
  // in an AskUserQuestion pop-up, its description: shown under it. A ruled line between rows
  // (above "Chat about this") is skipped. Any other shallow line (the question) ends the list.
  // A multi-select has one row with no number ("Next", "Submit"): it stays in the list, in screen
  // order, because a press counts the Down keys from the cursor row.
  const isSep = (l) => /^[\u2500-\u257f\-=.\u00b7]{4,}$/.test(l);
  const options = [];
  let wrap = [];
  let start = end;
  // Options share the column of their number (the plan prompt sits two columns further in than a
  // permission); a line indented past that column is a wrapped tail.
  const numCol = (l) => l.search(/\d/);
  const col = numCol(lines[end]);
  for (let i = end; i >= 0; i--) {
    const m = lines[i].match(OPTION);
    const act = !m && !wrap.length && options.length ? lines[i].match(ACTION) : null;
    if (m && numCol(lines[i]) === col) {
      const box = m[3].match(BOX);
      options.unshift({ n: Number(m[2]), label: box ? box[2] : m[3], more: wrap.join(" "), current: Boolean(m[1]), ...(box ? { checked: box[1] !== " " } : {}) });
      wrap = [];
      start = i;
    } else if (act) options.unshift({ n: null, action: true, label: act[2], more: "", current: Boolean(act[1]) });
    else if (lines[i].search(/\S/) > col) wrap.unshift(lines[i].trim());
    else if (options.length && isSep(lines[i].trim()) && (OPTION.test(lines[i - 1] ?? "") || ACTION.test(lines[i - 1] ?? ""))) continue;
    else break;
  }
  // "Next" under a single-select option is that option's wrapped tail, not a row.
  const multi = options.some((o) => o.checked !== undefined);
  for (let j = options.length - 1; j >= 0 && !multi; j--) {
    if (!options[j].action) continue;
    if (j > 0) options[j - 1].more = [options[j - 1].more, options[j].label].filter(Boolean).join(" ");
    options.splice(j, 1);
  }
  while (options[0]?.action) options.shift();
  if (options.filter((o) => !o.action).length < 2) return readBarePrompt(full);
  const footer = lines.slice(end + 1).join(" ");
  // AskUserQuestion's pop-up: a chip line ("\u2610 Header", or "\u2190 \u2612 A \u2610 B \u2714 Submit \u2192" for
  // several questions), then the question, "\u2502"-barred or plain. Its last tab ("Review your
  // answers") has no footer. Claude writes the question to the transcript only once answered, so
  // the screen is the source.
  const near = lines.slice(Math.max(0, start - 30), start);
  const ci = near.map((l) => /^\s*(\u2190\s+)?[\u2610\u2612\u2611\u2714]\s/.test(l)).lastIndexOf(true);
  const tabbed = ci >= 0 && /^\s*\u2190/.test(near[ci]);
  if (/enter to select/i.test(footer) || tabbed) {
    const unbar = (l) => l.replace(/^\s*\u2502\s*/, "").trim();
    const bar = near.filter((l) => /^\s*\u2502/.test(l)).map(unbar);
    const body = tabbed ? near.slice(ci + 1).map(unbar).filter(Boolean) : bar;
    if (body.length) {
      const tabs = ci >= 0 ? [...near[ci].matchAll(CHIP)].map((c) => ({ label: c[2].trim(), done: c[1] === "\u2612" || c[1] === "\u2611" })) : [];
      if (tabbed && /submit/i.test(tabs.at(-1)?.label ?? "")) tabs.pop();
      const review = /^review your answers/i.test(body[0]);
      return { ask: true, multi, tabs, review, question: review ? body[0] : body.join(" "), context: review ? body.slice(1) : tabs.length === 1 ? [near[ci].replace(/[\u2190\u2192]|\u2714\s+Submit/g, "").trim()] : [], options,
        cursor: Math.max(0, options.findIndex((o) => o.current)), esc: !review && /esc to cancel/i.test(footer), tab: false };
    }
  }
  // Only the lines after the last separator (a dotted or ruled line) belong to the prompt; above
  // it is the command or diff being asked about.
  const raw = lines.slice(Math.max(0, start - 12), start).map((l) => l.replace(/^[\s\u2502|]+/, "").trim());
  const sep = raw.map(isSep).lastIndexOf(true);
  let above = raw.slice(sep + 1).filter(Boolean);
  // Nothing between the separator and the question: show what is being asked about instead
  // (the command between the last two separators).
  if (above.length <= 1 && sep > 0) {
    const prev = raw.slice(0, sep).map(isSep).lastIndexOf(true);
    // Not for a file's numbered lines ("27 +## License"): the question names the file already.
    const block = raw.slice(prev + 1, sep).filter(Boolean).slice(-3);
    if (!block.every((l) => /^\d+(\s|$)/.test(l))) above = [...block, ...above];
  }
  const qi = above.map((l) => l.endsWith("?")).lastIndexOf(true);
  const question = qi >= 0 ? above[qi] : above[above.length - 1] ?? "";
  const context = (qi >= 0 ? above.slice(0, qi) : above.slice(0, -1)).slice(-3);
  return {
    question, context, options, ...readRequest(lines, start),
    cursor: Math.max(0, options.findIndex((o) => o.current)),
    esc: /esc to (cancel|exit|go back)/i.test(footer), tab: /tab to (amend|edit)/i.test(footer),
  };
}

// What a permission prompt asks to run, whole: { tool, request } with the prompt's title ("Bash
// command", "Tool use") and every line of the command or MCP call, however many screen lines it
// wraps over. The prompt opens with a solid rule; a Bash prompt puts the command between two
// dotted rules under its description. File prompts (a diff) and plans give no request.
function readRequest(lines, start) {
  let q = start - 1;
  while (q >= 0 && !/\?\s*$/.test(lines[q])) q--;
  if (q < 0 || start - q > 3) return { tool: null, request: [] };
  let top = q - 1;
  while (top >= 0 && !/^\s*\u2500{10,}\s*$/.test(lines[top])) top--;
  const body = lines.slice(top + 1, q);
  const title = top >= 0 ? (body.shift() ?? "").trim() : null;
  if (/file|edit|create|write|plan/i.test(title ?? "") || /^\s*(Do you want to (overwrite|create|make this edit)|Claude has written up a plan)/i.test(lines[q])) return { tool: title, request: [] };
  const dotted = (l) => /^\s*[\u2504\u2508\u254c\u254d]{4,}\s*$/.test(l);
  const dots = body.map((l, i) => (dotted(l) ? i : -1)).filter((i) => i >= 0);
  if (top < 0 && dots.length < 2) return { tool: null, request: [] }; // the prompt's top scrolled away: no telling where it starts
  let req = dots.length >= 2 ? body.slice(dots.at(-2) + 1, dots.at(-1)) : body.filter((l) => !dotted(l) && !/^\s*Tip:/.test(l));
  req = req.map((l) => l.replace(/^\s*\u2502/, "").replace(/\s+$/, ""));
  const indent = Math.min(...req.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  req = req.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
  while (req.length && !req[0].trim()) req.shift();
  while (req.length && !req.at(-1).trim()) req.pop();
  return { tool: title || null, request: req };
}

// A prompt whose options carry no numbers, only the cursor ("   No, exit" / " ❯ Yes, I trust
// this folder", above "Enter to confirm"), as in the folder trust check. Its question is the
// paragraph with a "?" above the options; the paragraphs before it are context.
function readBarePrompt(lines) {
  let f = lines.length - 1;
  while (f >= 0 && !/enter to (confirm|select)/i.test(lines[f])) f--;
  if (f < 0) return null;
  let i = f - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  const options = [];
  for (; i >= 0 && lines[i].trim(); i--) {
    const m = lines[i].match(/^\s{0,4}([\u276f\u203a>])?\s+(\S.*?)\s*$/);
    if (!m || /^\s{5,}/.test(lines[i])) break;
    options.unshift({ label: m[2], more: "", current: Boolean(m[1]) });
  }
  if (options.length < 2 || options.length > 6 || options.filter((o) => o.current).length !== 1) return null; // more: not a list
  options.forEach((o, j) => { o.n = j + 1; });
  const isSep = (l) => /^[\u2500-\u257f\-=.\u00b7]{4,}$/.test(l);
  const above = lines.slice(Math.max(0, i - 30), i + 1).map((l) => l.trim());
  const body = above.slice(above.map(isSep).lastIndexOf(true) + 1);
  const paras = body.join("\n").split(/\n\s*\n/).map((x) => x.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
  const qi = paras.map((x) => x.includes("?")).lastIndexOf(true);
  const footer = lines.slice(f).join(" ");
  return {
    question: qi >= 0 ? paras[qi] : paras.at(-1) ?? "", context: (qi >= 0 ? paras.slice(0, qi) : paras.slice(0, -1)).slice(-3), options,
    cursor: options.findIndex((o) => o.current), esc: /esc to (cancel|exit|go back)/i.test(footer), tab: false,
  };
}

// The text in Claude Code's input box, as the screen shows it: the "\u276f" lines between the last
// two rules, above the mode line. Empty when the box is empty or the screen shows something else.
function terminalInput(screen) {
  const lines = screen.map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  const rule = (l) => /^[\u2500-\u257f]{10,}/.test(l.trim());
  let end = lines.length - 1;
  while (end >= lines.length - 4 && end >= 0 && !rule(lines[end])) end--;
  if (end < 1 || !rule(lines[end])) return "";
  let start = end - 1;
  while (start >= 0 && end - start < 40 && !rule(lines[start])) start--;
  const box = lines.slice(start + 1, end);
  if (start < 0 || !rule(lines[start]) || !/^\u276f(\s|$)/.test(box[0] ?? "")) return "";
  return [box[0].replace(/^\u276f\s?/, ""), ...box.slice(1).map((l) => l.replace(/^ {1,2}/, ""))].join("\n").trim();
}

// The message list is the costly part of the Reader, so it lives in a retained child view that
// rebuilds only when the chat or its own toggles change (refresh), not on every herdr change (an
// agent's status, focus, shared state) that repaints the rest of the pane.
// RipplePoint's tickets live in Linear (team RPT, was RIP: Linear redirects the old keys); RIPPLE-<n> stays on Jira.
const LINEAR_KEY = /^(RPT|RIP)-\d+$/i;
const linearUrl = (key) => `https://linear.app/ripplepoint/issue/${key.toUpperCase().replace(/^RIP-/, "RPT-")}`;

const STREAMS = new Map(); // key -> Reader that owns the list
class StreamView extends View {
  init(props) { this.key = props?.key; }
  render(cx) { return STREAMS.get(this.key)?.renderStream(cx) ?? div(); }
}

// The clipboard helpers: PowerShell on Windows, AppleScript on macOS.
const MAC = platform === "macos"; // Herdr's own name for it, not Node's "darwin"
function helper(name, ...args) {
  const file = `${appHome()}/mods/reader/${name}`;
  return MAC ? exec("osascript", [`${file}.applescript`, ...args])
    : exec("powershell", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", `${file}.ps1`, ...args]);
}



export default class Reader extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.auto = Boolean(p.auto);
    if (this.auto) {
      if (!checking()) cx.timer.every(700, () => { if (shared("reader.off")) this.closeAll(); else this.autoOpen(); this.nameTabs(); this.noteAsks(); });
      return;
    }
    this.terminal = p.terminal ?? null;
    this.items = [];
    this.agg = { decisions: [], running: {}, prs: {}, tickets: [], files: [] };
    this.waiting = { question: null, ask: null };
    this.title = null;
    this.model = null;
    this.ctx = null;
    this.usage = null;
    this.usageText = null;
    this.session = null;
    this.path = null;
    this.shown = SHOWN;
    this.open = new Set(); // expanded tool rows, long replies and summaries
    this.picks = {}; // numbered question -> "yes" | "no"
    this.sentAt = 0;
    this.width = 0;
    this.height = 0;
    this.plan = null;
    this.scroll = ScrollHandle.new();
    this.dockScroll = ScrollHandle.new();
    this.follow = shared(FOLLOW)?.[this.terminal] !== false;
    this.full = new Set(); // messages already drawn in full (see renderStream)
    this.key = `reader-${Date.now()}-${Math.random()}`;
    STREAMS.set(this.key, this);
    this.streamView = cx.new(StreamView, { key: this.key });
    this.input = TextareaState.new({ placeholder: "Message Claude", rows: 2 });
    this.input.set_auto_grow(1, 8);
    // Saving any file of this mod reloads every Reader with an empty box: put the draft back.
    this.draft = shared(DRAFTS)?.[this.terminal] ?? "";
    if (this.draft) this.input.set_value(this.draft);
    this.input.on("change", (_e, cx) => {
      const bash = this.bashMode();
      if (bash !== this.wasBash) { this.wasBash = bash; if (cx) this.refresh(cx); }
    });
    this.input.on("submit", (_e, cx) => { if (!this.menuKey("enter", cx)) this.sendInput(cx); });
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.handle = cx.focus_handle();
    this.pressAt = null; // where a press in the message list started (noteSelection)
    this.selected = false; // a drag or double-click in the messages left text selected
    this.pending = []; // messages sent but not in the transcript yet
    this.screen = null; // the terminal's last lines while a prompt waits there
    this.zoomedOnce = false;
    if (checking()) return;
    cx.spawn(async (cx) => { await this.load(cx); });
    cx.timer.every(POLL_MS, (cx) => { this.load(cx); });
    cx.timer.every(1500, (cx) => this.tick(cx));
    cx.timer.after(60, () => { if (this.isShown()) this.settle(); }); // cover the terminal at once, not at the first tick
    cx.timer.every(300, (cx) => { this.noteShown(cx); if (this.bashMode() !== this.drawnBash || this.menuQuery() !== this.drawnQuery) this.refresh(cx); if (this.isShown()) this.notePinned(cx); }); // Follow pauses and resumes soon after a scroll
  }

  // ---- the "/" menu ----

  // What is typed of a command name ("/co" -> "co"); null when the box is not a lone "/word".
  menuQuery() {
    const m = this.input.value().match(/^\/([\w:.-]*)$/);
    return m && this.menuOff !== m[0] ? m[1].toLowerCase() : null;
  }

  // Commands and skills of this chat's folder, read by commands.mjs and kept for 2 minutes.
  loadCommands(cx) {
    const term = terminals().find((x) => x.address === this.terminal);
    const cwd = term?.labels?.["claude.cwd"] ?? term?.cwd ?? "";
    const hit = COMMANDS.get(cwd);
    if (hit && (hit.loading || Date.now() - hit.at < 120000)) return hit.list;
    COMMANDS.set(cwd, { list: hit?.list ?? [], at: Date.now(), loading: true });
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${appHome()}/mods/reader/commands.mjs`, cwd], { timeout: 10000 }).catch(() => null);
      let list = hit?.list ?? [];
      try { if (r?.code === 0) list = JSON.parse(r.stdout); } catch { /* keep the old list */ }
      COMMANDS.set(cwd, { list, at: Date.now(), loading: false });
      this.refresh(cx);
    });
    return hit?.list ?? [];
  }

  // Names that start with the typed text first, then names that contain it.
  menuItems(cx) {
    const q = this.menuQuery();
    if (q !== this.menuFor) { this.menuFor = q; this.menuSel = 0; this.menuTop = 0; }
    if (q === null) return [];
    const all = this.loadCommands(cx);
    const name = (c) => c.name.slice(1).toLowerCase();
    return [...all.filter((c) => name(c).startsWith(q)), ...all.filter((c) => !name(c).startsWith(q) && name(c).includes(q))];
  }

  fillCommand(c, cx) {
    this.input.set_value(`${c.name} `);
    this.menuSel = 0;
    this.input.focus();
    this.refresh(cx);
  }

  // Up/Down move, Tab fills, Enter fills (or sends a name typed in full), Escape hides.
  // True when the key was the menu's.
  menuKey(key, cx) {
    const items = this.menuItems(cx);
    if (!items.length) return false;
    const sel = Math.min(this.menuSel ?? 0, items.length - 1);
    if (key === "down" || key === "up") { this.menuSel = (sel + (key === "down" ? 1 : items.length - 1)) % items.length; this.refresh(cx); return true; }
    if (key === "escape") { this.menuOff = this.input.value(); this.refresh(cx); return true; }
    if (key === "tab") { this.fillCommand(items[sel], cx); return true; }
    if (key === "enter") {
      if (items[sel].name === this.input.value()) return false;
      this.fillCommand(items[sel], cx);
      return true;
    }
    return false;
  }

  commandMenu(t, cx) {
    this.drawnQuery = this.menuQuery();
    const items = this.menuItems(cx);
    if (!items.length) return null;
    const ROWS = 8;
    const sel = Math.min(this.menuSel ?? 0, items.length - 1);
    let first = Math.min(this.menuTop ?? 0, Math.max(0, items.length - ROWS));
    if (sel < first) first = sel;
    if (sel >= first + ROWS) first = sel - ROWS + 1;
    this.menuTop = first;
    return v_flex().id("cmd-menu").flex_none().mx(10).mb(-1).rounded(7).border_1().border_color(t.input).bg(t.raised).py(3)
      .children(items.slice(first, first + ROWS).map((c, k) => {
        const i = first + k;
        return h_flex().id(`cmd-${c.name}`).gap(10).px(8).py(2).items_center().cursor_pointer().bg(i === sel ? t.selected : t.raised).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.fillCommand(c, cx))
          .child(div().flex_none().w(170).truncate().text_size(12).font_family("Cascadia Mono").text_color(i === sel ? t.accent : t.foreground).child(c.name))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(c.desc))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(c.src));
      }))
      .child(h_flex().px(8).pt(2).text_size(10.5).text_color(t.dim).child(`${sel + 1} of ${items.length} · Up/Down to move · Tab or Enter to fill · Esc to hide`));
  }

  // A message that starts with "!" runs as a shell command in Claude Code (its bash mode).
  bashMode() {
    return this.input.value().startsWith("!");
  }

  myPane() {
    const tab = panes().find((p) => p.terminal === this.terminal)?.tab;
    return panes().find((p) => p.mod === "reader" && p.tab === tab) ?? null;
  }

  // The chat's model and context window, from what the status line saved for this session
  // (claude/statusline.mjs). The transcript has no window size, so it is the fallback only.
  async readUsage(cx) {
    if (!this.session) return;
    const text = await readTextFile(`${appHome()}/data/reader/status/${this.session}.json`).catch(() => null);
    if (!text || text === this.usageText) return;
    this.usageText = text;
    try { this.usage = JSON.parse(text); } catch { return; }
    this.refresh(cx);
  }

  usageChip(t) {
    const u = this.usage?.model ? this.usage : null;
    const w = u?.context_window;
    const used = w?.current_usage ? (w.current_usage.input_tokens ?? 0) + (w.current_usage.cache_read_input_tokens ?? 0) + (w.current_usage.cache_creation_input_tokens ?? 0) : this.ctx ?? 0;
    const cap = Math.min(w?.context_window_size ?? Infinity, u?.compact_window ?? Infinity);
    const size = Number.isFinite(cap) ? cap : null;
    const pct = w?.used_percentage ?? (size ? Math.round((used / size) * 100) : null);
    const k = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
    const name = u?.model?.display_name ?? modelName(u?.model?.id ?? this.model);
    // A pill: the model in the accent color, then the context used with a small fill bar that
    // turns the working color past half and the blocked color from 80%.
    const fill = pct >= 80 ? t.blocked : pct >= 50 ? t.working : t.accent;
    return h_flex().id("usage").flex_none().h(22).px(8).gap(7).items_center().rounded(11)
      .bg(t.raised).border_1().border_color(pct >= 80 ? t.blocked : t.border)
      .tooltip(`${u?.model?.id ?? this.model} · ${used.toLocaleString()} tokens in context${size ? ` of ${size.toLocaleString()}` : ""}`)
      .child(div().text_size(11.5).font_weight(700).text_color(t.accent).child(name))
      .child(div().w(1).h(12).bg(t.border))
      .child(div().text_size(11.5).font_weight(600).text_color(t.foreground).child(size ? `${k(used)} / ${k(size)}` : k(used)))
      .when(pct !== null, (el) => el
        .child(div().w(40).h(5).rounded_full().bg(t.border).overflow_hidden()
          .child(div().h_full().rounded_full().bg(fill).w(Math.max(2, Math.min(40, (40 * pct) / 100)))))
        .child(div().text_size(11).font_weight(600).text_color(pct >= 50 ? fill : t.muted).child(`${pct}%`)));
  }

  // Ctrl+C as in the terminal: with a selection it copies, else it stops Claude while it works,
  // else clears the message box. A selection in the box is read directly; one in the messages
  // cannot be, so a drag or double-click there counts as one until the next press (selected).
  // Passing the key on lets the window's own Ctrl+C binding (shell_root::Copy) copy it.
  ctrlC(e, cx) {
    if (e.keystroke !== "ctrl-c") return;
    const r = this.input.selected_range();
    if (this.selected || (r && r.start !== r.end)) return;
    const status = panes().find((p) => p.terminal === this.terminal)?.status;
    if (status === "working") this.interrupt(cx);
    else if (this.input.value()) this.input.set_value("");
    else return;
    cx.stop_propagation();
    this.refresh(cx);
  }

  // Copy on select, like herdr's terminals: a drag or a double/triple click in the message list
  // leaves text selected, and copy-key (.ps1 / .applescript) presses the copy key in the herdr window
  // so its own binding copies it (ctrlC lets Ctrl+C through while selected). Mods cannot copy the selection
  // themselves: they cannot read it, and window.dispatch_action runs herdr commands only.
  noteSelection(e) {
    const d = this.pressAt;
    this.pressAt = null;
    this.selected = Boolean(d && Math.hypot(e.position.x - d.x, e.position.y - d.y) > 3) || (e.click_count ?? 1) >= 2;
    if (this.selected) helper("copy-key").catch(() => {});
  }

  // A sent message not seen in the transcript after 2 minutes stops showing as "sending".
  // A message sent while Claude works is queued until Claude takes it, however long that is: it
  // stays. A failed send stays too, until the next send.
  pendingExpired(m) {
    if (m.failed) return false;
    const working = panes().find((p) => p.terminal === this.terminal)?.status === "working";
    return !working && Date.now() - Date.parse(m.t) >= 120000;
  }

  // Covers the terminal the first time it shows, and mirrors the terminal's screen while Claude
  // waits on a prompt that lives only there (a permission, a multiple-choice question).
  async tick(cx) {
    if (!this.isShown()) return;
    this.notePinned(cx);
    this.saveDraft();
    // load() runs only when the transcript grows: expire here too, or a row can stay forever.
    if (this.pending.some((m) => this.pendingExpired(m))) { this.pending = this.pending.filter((m) => !this.pendingExpired(m)); this.refresh(cx); }
    this.settle();
    // The prompt first: the stack lookup is a network call and must not hold it back.
    await this.readScreen(cx);
    await this.readUsage(cx);
    this.readStacks(cx);
  }

  // A new Reader covers its terminal and takes the keyboard, once per pane: a reload of the mod
  // (any save of its files) must not zoom it again or pull the keyboard away from other work.
  settle() {
    const me = this.myPane();
    if (this.zoomedOnce || !me) return;
    this.zoomedOnce = true;
    const settled = shared(SETTLED) ?? {};
    if (settled[me.pane]) return;
    setShared(SETTLED, Object.fromEntries([...Object.entries(settled).slice(-59), [me.pane, Date.now()]]));
    if (!me.zoomed) run("pane.zoom", { pane: me.pane });
    run("pane.focus", { pane: me.pane });
    this.input.focus();
  }

  saveDraft() {
    const text = this.input.value();
    if (text === this.draft) return;
    this.draft = text;
    const { [this.terminal]: _old, ...rest } = shared(DRAFTS) ?? {};
    setShared(DRAFTS, text ? { ...rest, [this.terminal]: text } : rest);
  }

  async readScreen(cx) {
    const status = panes().find((p) => p.terminal === this.terminal)?.status;
    if (status === "blocked" || this.waiting.ask) {
      const r = await exec("hc", ["read", this.terminal, "--lines", "0"]).catch(() => null);
      const all = (r?.stdout ?? "").split("\n").map((l) => l.replace(/\s+$/, ""));
      const lines = all.filter((l) => l.trim());
      const before = this.screen?.join("\n");
      this.screen = lines.slice(-60);
      this.screenRaw = all.slice(-80); // with blank lines: readBarePrompt needs them
      await this.readPlan(lines);
      // A new prompt changes the dock's height: while following, stay on the newest message.
      if (this.sticks() && before !== this.screen.join("\n")) this.toBottom = true;
      this.refresh(cx);
    } else if (this.screen) { this.screen = null; this.plan = null; this.dockBottomed = false; this.refresh(cx); }
  }

  // What a permission prompt asks to run: { tool, label, text }. The transcript's started call
  // holds the whole command or MCP input; the one the screen shows wins when several wait. With
  // no such call, the request as the screen draws it.
  permissionRequest(prompt) {
    const flat = (x) => String(x ?? "").replace(/[\s\u2502]+/g, "");
    const screen = flat(prompt.request?.join("\n") || this.screen?.join("\n"));
    const calls = (this.waiting.calls ?? []).filter((c) => c.detail);
    const call = calls.findLast((c) => screen.includes(flat(c.detail).slice(0, 60)) || screen.includes(c.name.split("__").pop()))
      ?? (calls.length === 1 ? calls[0] : null);
    const mcp = (n) => n.match(/^mcp__(.+?)__(.+)$/);
    if (call) {
      const m = mcp(call.name);
      return { tool: m ? `${m[1]} · ${m[2]}` : call.name, label: m ? "" : call.label, text: call.detail };
    }
    if (!prompt.request?.length) return null;
    return { tool: prompt.tool ?? "Request", label: "", text: prompt.request.join("\n") };
  }

  // The request in full: tool name, its description, every line in monospace, wrapped, with Copy.
  requestBlock(t, r) {
    const lines = r.text.split("\n");
    return v_flex().id("perm-req").flex_none().gap(6).p(8).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().px(6).rounded(4).bg(t.raised).text_size(11.5).font_weight(700).text_color(t.ansi6).child(r.tool))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(r.label ?? ""))
        .child(this.copyBtn(t, "perm-req-copy", r.text, "Copy")))
      .child(v_flex().w_full().min_w(0).font_family("Cascadia Mono").text_size(12).text_color(t.ansi3)
        .children(lines.map((l, j) => div().id(`prq-${j}`).w_full().min_w(0).child(l.replace(/^ +/, (m) => "\u00a0".repeat(m.length)) || "\u00a0"))));
  }

  // A press on a row of the prompt the terminal shows: the cursor moves to that row, then Enter.
  choosePrompt(prompt, i, cx) {
    const d = i - prompt.cursor;
    const keys = [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
    const typed = /^(type something|tell claude what to change)/i.test(prompt.options[i].label);
    if (prompt.options[i].checked !== undefined && !typed) { this.press(keys, cx); return; }
    if (this.pressing) return;
    exec("hc", ["keys", this.terminal, ...keys]);
    this.sentAt = Date.now() - 6500;
    this.screen = null;
    this.dockBottomed = false;
    // "Type something." and the plan's "Tell Claude what to change" open a text field in the
    // terminal: type it there.
    if (typed) this.showTerminal(true);
  }

  // Stops the turn. Stopped before Claude has answered, Claude Code puts the message back in the
  // terminal's input box, where it would join the next message sent: it moves to this box instead.
  interrupt(cx) {
    this.sentAt = 0;
    cx.spawn(async (cx) => {
      await exec("hc", ["interrupt", this.terminal]).catch(() => null);
      await cx.sleep(700);
      const r = await exec("hc", ["read", this.terminal, "--lines", "0"]).catch(() => null);
      const left = terminalInput((r?.stdout ?? "").split("\n"));
      if (!left) return;
      await exec("hc", ["keys", this.terminal, "ctrl+c"]).catch(() => null); // clears a box that has text
      const squash = (x) => x.replace(/\s+/g, "");
      const sent = this.lastSent && squash(this.lastSent.text) === squash(left) ? this.lastSent.text : left; // the screen wraps
      if (!this.input.value()) this.input.set_value(sent);
      this.lastSent = null;
      this.refresh(cx);
    });
  }

  // Keys that leave the prompt open (a checkbox). A press counts Down keys from the cursor row the
  // last read saw, so further presses wait until the redrawn pop-up is read again.
  press(keys, cx) {
    if (this.pressing) return;
    this.pressing = true;
    cx.spawn(async (cx) => {
      await exec("hc", ["keys", this.terminal, ...keys]).catch(() => null);
      await cx.sleep(250);
      await this.readScreen(cx).catch(() => null);
      this.pressing = false;
    });
  }

  // The plan dialog is taller than the terminal, so Claude Code redraws the whole screen and
  // clears the scrollback: the plan's top can't be scrolled to there. Its footer names the plan
  // file ("ctrl+g to edit in Notepad · ~\.claude\plans\x.md"); the dock shows that file.
  async readPlan(lines) {
    const m = lines.join("\n").match(/[\\/]\.claude[\\/]plans[\\/]([\w.-]+\.md)/);
    if (!m) { this.plan = null; return; }
    const text = await readTextFile(`${home()}/.claude/plans/${m[1]}`).catch(() => null);
    this.plan = text ? { name: m[1], text } : null;
  }

  async sendInput(cx, force) {
    const text = this.input.value().replace(/\s+$/, "");
    if (!text.trim()) return;
    // The box still starting with the message sent last ("no" then "noyes") means old text was
    // left in it: ask before sending instead of sending the run-together text.
    const last = this.lastSent;
    if (!force && last && Date.now() - last.at < 30 * 60000 && text.length > last.text.length && text.startsWith(last.text)) {
      this.leftover = { text, rest: text.slice(last.text.length).replace(/^\s+/, ""), old: last.text };
      this.refresh(cx);
      return;
    }
    this.leftover = null;
    this.input.set_value("");
    this.pending = this.pending.filter((m) => !m.failed);
    const dialog = DIALOGS.has(text.split(/\s/)[0]) ? text.split(/\s/)[0] : null;
    if (!dialog) this.pending.push({ text, t: new Date().toISOString() }); // a dialog command never reaches the transcript
    this.pinned = true; // your own message is shown, whatever Follow says
    this.toBottom = true;
    const sent = await this.send(text, cx);
    if (!dialog || !sent) return;
    await this.addCard(dialog, cx);
    await this.closeDialog(cx);
  }

  // A card for a command that leaves no trace in the transcript, with the facts as they are now.
  async addCard(name, cx) {
    let data = null;
    if (name === "/usage" || name === "/cost") {
      const text = await readTextFile(`${appHome()}/data/reader/usage.json`).catch(() => null);
      let u = null;
      try { u = JSON.parse(text); } catch { /* no usage file */ }
      data = { limits: u?.rate_limits ?? null, at: u?.t ?? null, cost: this.cost };
    } else if (name === "/status") {
      data = { session: this.session, cwd: this.cwdSeen, model: this.usage?.model?.id ?? this.model, cc: this.cc, mode: this.mode, title: this.title };
    }
    const all = shared(CARDS) ?? {};
    const mine = [...(all[this.session] ?? []), { name, t: new Date().toISOString(), data }].slice(-20);
    setShared(CARDS, Object.fromEntries([...Object.entries(all).filter(([k]) => k !== this.session).slice(-29), [this.session, mine]]));
    this.toBottom = true;
    this.refresh(cx);
  }

  // The command opened a dialog in the terminal, which then waits for Esc. Esc also stops a
  // working turn, so it is pressed only while the screen shows a dialog.
  async closeDialog(cx) {
    for (let i = 0; i < 10; i++) {
      await cx.sleep(500);
      const r = await exec("hc", ["read", this.terminal, "--lines", "0"]).catch(() => null);
      // A dialog draws under a ▔ rule and replaces the input box (which sits between ─ rules).
      const lines = (r?.stdout ?? "").split("\n");
      const open = lines.findLastIndex((l) => /^▔{20,}\s*$/.test(l)) > lines.findLastIndex((l) => /^─{20,}\s*$/.test(l));
      if (open) { await exec("hc", ["keys", this.terminal, "esc"]).catch(() => null); return; }
    }
  }

  keys(key) { exec("hc", ["keys", this.terminal, key]); }

  // A paste with no text (a screenshot, copied files): save the clipboard image as a PNG and put
  // its path in the message, as herdr's terminal paste does; Claude reads the file.
  // Ctrl+V pastes a clipboard image as in Claude Code's terminal. The box's own paste (Cmd+V on a
  // Mac) reaches pasteImage through paste_other only when the clipboard has no text.
  ctrlV(e, cx) {
    if (e.keystroke !== "ctrl-v" || !MAC) return;
    cx.stop_propagation();
    this.pasteImage(cx);
  }

  async pasteImage(cx) {
    const out = `${appHome()}/data/reader/pasted/pasted-${Date.now()}.png`;
    const r = await helper("paste-image", MAC ? out : out.replace(/\//g, "\\")).catch(() => null);
    const said = (r?.stdout ?? "").trim();
    const paths = said.startsWith("image ") ? [said.slice(6)] : said.startsWith("files ") ? said.slice(6).split("|") : [];
    if (!paths.length) return;
    this.input.replace(`${paths.join(" ")} `);
    this.input.focus();
    this.refresh(cx);
  }

  // ---- auto: one Reader per Claude pane in the shown tab ----

  // The Reader switch in the Settings popup (chrome-dev) sets reader.off: open Readers close and none
  // open. Turned back on, every Claude pane gets one again.
  closeAll() {
    for (const p of panes()) if (p.mod === "reader" && !p.terminal) run("pane.close", { pane: p.pane });
    for (const x of terminals()) if (x.labels?.[OPENED]) exec("hc", ["label", x.address, `${OPENED}=`]).catch(() => null);
  }

  autoOpen() {
    const f = focused();
    if (!f?.tab) return;
    const all = panes();
    const here = all.filter((p) => p.tab === f.tab);
    if (here.some((p) => p.mod === "reader")) return;
    const terms = terminals();
    const sessions = new Set(terms.filter((x) => x.labels?.["claude.session"]).map((x) => x.address));
    const claude = here.find((p) => isClaude(p, sessions));
    if (!claude) return;
    if (terms.find((x) => x.address === claude.terminal)?.labels?.[OPENED]) return;
    exec("hc", ["label", claude.terminal, `${OPENED}=1`]).catch(() => null);
    run("pane.split", { pane: claude.pane, direction: "right", mod: "reader", props: { terminal: claude.terminal } });
  }

  // A Claude that stopped on a question marks its space as waiting: each time a Claude terminal
  // stops working, its transcript is read and the ASKS label set to the open question count
  // (space-panel shows such an agent as blocked). Every Claude, also those with no Reader open.
  async noteAsks() {
    if (this.asking) return;
    this.askSeen ??= new Map();
    const stateOf = (x) => (typeof x.status === "string" ? x.status : x.status?.state) ?? "idle";
    const due = [];
    const stale = [];
    for (const x of terminals()) {
      if (!x.labels?.["claude.session"]) { if (x.labels?.[ASKS]) stale.push(x.address); continue; }
      if (stateOf(x) === "working") { this.askSeen.delete(x.address); continue; }
      const seen = `${stateOf(x)}|${x.status_ms ?? ""}|${x.labels["claude.session"]}`;
      if (this.askSeen.get(x.address) !== seen) due.push([x, seen]);
    }
    if (!due.length && !stale.length) return;
    this.asking = true;
    try {
      for (const address of stale) await exec("hc", ["label", address, `${ASKS}=`]).catch(() => null);
      for (const [x, seen] of due) {
        const r = await exec("node", [`${appHome()}/mods/reader/parse.mjs`, x.labels["claude.session"]], { timeout: 60000 }).catch(() => null);
        let q;
        try { q = JSON.parse(r?.stdout ?? "").waiting?.question; } catch { continue; } // retried next tick
        this.askSeen.set(x.address, seen);
        const n = q ? Math.max(1, q.all?.length ?? 0) : 0;
        if (String(n || "") !== (x.labels[ASKS] ?? "")) await exec("hc", ["label", x.address, `${ASKS}=${n || ""}`]).catch(() => null);
      }
    } finally { this.asking = false; }
  }

  // Claude tabs are named "<Pokemon> - <name>" ("Vanillite - herdr config"): the herdr phone app
  // runs no mods but shows tab names, so this is how the agent's name reaches the phone. The
  // Pokemon is the dev workspace card's (space-panel, shared "space.pokemon"); a rename or a new
  // Pokemon is followed. hx strips the prefix again (tabBase) so names never double.
  nameTabs() {
    if (Date.now() - (this.namedAt ?? 0) < 10000) return;
    this.namedAt = Date.now();
    const pokemon = shared("space.pokemon") ?? {};
    const all = panes();
    const sessions = new Set(terminals().filter((x) => x.labels?.["claude.session"]).map((x) => x.address));
    const known = new Set(NAMES);
    // The tab's own name: without "<Pokemon> - ", and a tab named just its Pokemon stands for
    // its space's name.
    const strip = (name, space) => {
      if (known.has(name)) return space.name;
      const i = name.indexOf(" - ");
      return i > 0 && known.has(name.slice(0, i)) ? name.slice(i + 3) : name;
    };
    for (const space of spaces()) {
      const poke = NAMES[(pokemon[space.id] ?? 0) - 1];
      if (!poke) continue;
      for (const tab of space.tabs) {
        if (!all.some((p) => p.tab === tab.id && isClaude(p, sessions))) continue;
        // The phone shows "<space>  <tab>": a tab named like its space would read twice there
        // ("herdr config  Vanillite - herdr config"), so such a tab is named by its Pokemon alone.
        const base = strip(tab.name, space);
        const want = base.trim().toLowerCase() === space.name.trim().toLowerCase() ? poke : `${poke} - ${base}`;
        if (tab.name !== want) run("tab.rename", { id: tab.id, name: want });
      }
    }
  }

  // ---- data ----

  // The session Claude is in now: its own session file (~/.claude/sessions/<pid>.json) for the
  // pane's foreground process. The claude.session label can lag behind: it is set by a
  // SessionStart hook that may miss, and a new `claude` in the same pane starts a new session.
  async liveSession() {
    try {
      const r = await exec("hc", ["get", this.terminal, "--json"]);
      const pid = JSON.parse(r.stdout || "{}").foreground?.pid;
      if (pid) {
        const text = await readTextFile(`${home()}/.claude/sessions/${pid}.json`);
        const id = text ? JSON.parse(text).sessionId : null;
        if (id) return id;
      }
    } catch {
      // fall back to the label
    }
    return this.sessionOf();
  }

  sessionOf() {
    return terminals().find((x) => x.address === this.terminal)?.labels?.["claude.session"] ?? null;
  }

  // The tab came into view: read now. A repaint alone is no signal, a hidden view may get none.
  noteShown(cx) {
    const now = this.isShown();
    if (now && !this.seen) {
      this.refresh(cx);
      if (this.stale || !this.session) this.load(cx);
    }
    this.seen = now;
  }

  // A first read that found nothing (the session label or file is late) tries again soon.
  retry(cx, why) {
    if (this.session || (this.tries ?? 0) >= 20) return;
    this.tries = (this.tries ?? 0) + 1;
    cx.timer.after(300, (cx) => { this.load(cx); });
  }

  // Only the Reader on screen reads; a hidden one catches up when its tab shows again.
  isShown() {
    const tab = panes().find((p) => p.terminal === this.terminal)?.tab;
    return Boolean(tab) && focused()?.tab === tab;
  }

  async load(cx) {
    if (!this.isShown()) { this.stale = true; return; }
    this.notePinned(cx);
    this.stale = false;
    if (this.loading && Date.now() - this.loadingSince < LOAD_STUCK_MS) { this.dirty = true; return; }
    const run = (this.loadRun = (this.loadRun ?? 0) + 1);
    this.loading = true;
    this.loadingSince = Date.now();
    try {
      const session = await this.liveSession();
      if (!session) { this.retry(cx, "no session"); return; }
      const first = session !== this.session;
      const parse = (full) => exec("node", [`${appHome()}/mods/reader/parse.mjs`, session, ...(full ? ["--full"] : [])], { timeout: 60000 }).then((r) => JSON.parse(r.stdout || "{}"));
      let data = await parse(first);
      // parse.mjs keeps one read offset per session: lines another run read (a second Reader, a
      // result lost to an error) never come again, so read the whole kept tail instead.
      if (!first && !data.replaced && data.start !== this.offset) data = await parse(true);
      if (run !== this.loadRun) return;
      if (data.missing || data.error) { this.retry(cx, data.missing ? "missing" : String(data.error)); return; }
      this.offset = data.offset;
      if (first) { this.session = session; this.tries = 0; this.usage = null; this.usageText = null;this.shown = SHOWN; this.open.clear(); this.full = new Set(); }
      this.items = data.replaced ? data.items : this.items.concat(data.items).slice(-1200);
      // A slash command arrives as a command row ("/pr-review 1049"), not as a message; its arguments
      // can come back changed, so the command name alone settles it.
      // Text left in Claude's input box joins the message ("got with option 1actually ..."), so a
      // message that ends with the sent text counts as arrived too.
      // A pasted image's path is "[Image #1]" in the transcript: both count as the same word.
      const flat = (x) => x.replace(/\[Image #\d+\]|\S+\.(?:png|jpe?g|gif|webp)(?=\s|$)/gi, "\u0001").replace(/\s+/g, " ").trim();
      const said = data.items.filter((x) => x.k === "user" || x.k === "peer" || x.kind === "cmd").map((x) => flat(x.text));
      const arrived = (m) => {
        const text = flat(m.text);
        return said.some((s) => s === text || s.endsWith(text)) || (text.startsWith("/") && said.some((s) => s.split(" ")[0] === text.split(" ")[0]));
      };
      this.pending = this.pending.filter((m) => !arrived(m) && !this.pendingExpired(m));
      this.agg = data.agg;
      this.waiting = data.waiting ?? this.waiting;
      this.title = data.title;
      this.model = data.model;
      this.skill = data.skill ?? null;
      this.cost = data.cost ?? null; this.mode = data.mode ?? null; this.cc = data.cc ?? null; this.cwdSeen = data.cwd ?? null;
      this.ctx = data.ctx;
      if (data.path && data.path !== this.path) { this.path = data.path; this.watch(cx); }
      // Reading further up (Follow off, or scrolled away from the end): the view must not move.
      // The drawn window grows by what arrived, or its oldest rows would drop off the top and
      // pull the text up under the reader.
      const stick = first || this.sticks();
      if (!stick && !data.replaced) this.shown = Math.min(600, this.shown + data.items.filter((x) => x.k !== "result" && x.k !== "answer").length);
      if ((first || data.items.length) && stick) this.toBottom = true;
      this.refresh(cx);
    } catch (e) {
      // a half-written state file or a busy machine: the next change or poll tries again
      this.retry(cx, `threw ${e}`);
    } finally {
      if (run === this.loadRun) {
        this.loading = false;
        if (this.dirty) { this.dirty = false; this.load(cx); }
      }
    }
  }

  watch(cx) {
    this.watcher?.cancel();
    const dir = this.path.replace(/[\\/][^\\/]+$/, "");
    const gen = (this.watchGen = (this.watchGen ?? 0) + 1);
    cx.spawn(async (cx) => {
      while (gen === this.watchGen) {
        const w = (this.watcher = watchFolder(dir));
        const armed = Date.now();
        const changed = await w.catch(() => null);
        if (changed === null || gen !== this.watchGen) return; // rejected (too many watches): POLL_MS covers it
        // [] without our cancel: herdr reclaimed the idle watch, so watch again (POLL_MS covers a
        // watch that keeps ending at once). A batch with the root path means refresh everything.
        if (!changed.length) { if (Date.now() - armed < 1000) return; continue; }
        if (changed.some((p) => p === dir || (p.endsWith(".jsonl") && p.includes(this.session)))) await this.load(cx);
      }
    });
  }

  async close() { this.watchGen = (this.watchGen ?? 0) + 1; this.watcher?.cancel(); this.scroll?.release(); this.dockScroll?.release(); STREAMS.delete(this.key); this.streamView?.release(); }

  // Types the answer into the chat (hx wakes a sleeping pane first), as if Alex typed it.
  async send(text, cx) {
    this.sentAt = Date.now();
    this.picks = {};
    this.lastSent = { text, at: Date.now() };
    // A dock answer leaves no copy of itself in the message box.
    if (this.input.value().trim() === text.trim()) this.input.set_value("");
    this.refresh(cx);
    const r = await exec("node", [`${appHome()}/hx/hx.mjs`, "send", this.terminal, text]).catch((e) => ({ code: 1, stderr: String(e) }));
    if (!r || r.code === 0) return true;
    // Not sent: say why on its row and give the text back, unless something new was typed.
    const why = String(r.stderr || r.stdout || "the terminal did not take it").trim().split("\n").pop().slice(0, 160);
    const row = this.pending.findLast((m) => m.text === text && !m.failed);
    if (row) row.failed = why; else this.pending.push({ text, t: new Date().toISOString(), failed: why });
    if (!this.input.value()) this.input.set_value(text);
    this.lastSent = null;
    this.refresh(cx);
    return false;
  }

  // "Reply in chat" is the Reader's own message box now.
  goToChat() { this.input.focus(); }

  // The terminal stays under the Reader; this lifts the Reader off it, or covers it again.
  // The Reader and its terminal take turns filling the tab: one is zoomed, never a split. The
  // terminal's header (mods/pane-dev) has the Reader button that brings this back.
  showTerminal(show) {
    const me = this.myPane();
    if (!me) return;
    const term = panes().find((p) => p.terminal === this.terminal);
    if (show) {
      if (me.zoomed) run("pane.zoom", { pane: me.pane });
      if (term && !term.zoomed) run("pane.zoom", { pane: term.pane });
      if (term) run("pane.focus", { pane: term.pane });
    } else {
      if (term?.zoomed) run("pane.zoom", { pane: term.pane });
      if (!me.zoomed) run("pane.zoom", { pane: me.pane });
      run("pane.focus", { pane: me.pane });
      this.input.focus();
    }
  }

  // ---- drawing helpers ----

  colors(t) {
    return {
      code: t.ansi3, ticket: t.ansi4, pr: t.accent, path: t.ansi6, url: t.ansi4, good: t.done, bad: t.blocked,
      num: t.ansi5, link: t.ansi4, bold: t.foreground, text: t.foreground,
    };
  }

  // A wrapping row of words. Tokens keep their spaces as their own small gaps.
  // A word that touches a token with no space between ("(#1652)", "requests.") stays glued to it:
  // pieces with no space between them share one unit, and only units get the gap.
  inline(t, text, id, base = {}) {
    const c = this.colors(t);
    const units = [];
    let open = false; // the last piece ended without a space, so the next one glues on
    let n = 0;
    const add = (el, glue) => { if (glue && units.length) units[units.length - 1].push(el); else units.push([el]); };
    for (const tok of tokens(text)) {
      if (tok.kind === "text" || tok.kind === "bold") {
        const bold = tok.kind === "bold";
        const raw = bold ? tok.text.slice(2, -2) : tok.text;
        const words = raw.split(/\s+/).filter(Boolean);
        words.forEach((w, j) => add(div().id(`${id}-${n++}`).text_color(base.color ?? c.text).when(bold || base.bold, (el) => el.font_weight(700)).child(w),
          j === 0 && open && !/^\s/.test(raw)));
        open = words.length > 0 ? !/\s$/.test(raw) : open && !/\s/.test(raw);
        continue;
      }
      const shown = tok.kind === "code" ? tok.text.slice(1, -1) : tok.kind === "link" ? tok.text.replace(/^\[([^\]]+)\].*$/, "$1") : tok.text;
      const href = tok.kind === "url" ? tok.text : tok.kind === "link" ? tok.text.replace(/^.*\]\(([^)]+)\)$/, "$1") : tok.kind === "pr" ? this.prUrl(tok.text) : tok.kind === "ticket" ? this.ticketUrl(tok.text) : null;
      let el = div().id(`${id}-${n++}`).text_color(c[tok.kind] ?? c.text);
      if (tok.kind === "code") el = el.px(4).rounded(4).bg(t.raised).font_family("Cascadia Mono").text_size(11.5);
      if (tok.kind === "ticket" || tok.kind === "pr") el = el.font_weight(600);
      if (href) el = el.cursor_pointer().hover((s) => s.underline()).tooltip(href).on_click((_e, cx) => this.openLink(href, cx));
      add(el.child(shown), open);
      open = true;
    }
    return h_flex().id(id).flex_wrap().gap_x(4).gap_y(1).min_w(0)
      .children(units.map((u, i) => (u.length === 1 ? u[0] : h_flex().id(`${id}-u${i}`).flex_none().children(u))));
  }

  // Links open inside herdr: a PR or Jira ticket as a tab of the Tasks board (as the sidebar cards
  // do, through its "tasks.request"), any other page in the system browser.
  // A touched file opens as a file tab (mod file-view) in this chat's space, rooted at its git
  // repo and listing all the repo's changes, or selects the tab that already shows it.
  async openFile(path) {
    const sep = MAC ? "/" : "\\";
    const native = (x) => x.replaceAll(/[\\/]/g, sep);
    const abs = native(path);
    const dir = abs.slice(0, abs.lastIndexOf(sep));
    const r = await exec("git", ["-C", dir, "rev-parse", "--show-toplevel"]).catch(() => null);
    const top = r?.code === 0 ? native(r.stdout.trim()) : "";
    const root = top && abs.toLowerCase().startsWith(`${top.toLowerCase()}${sep}`) ? abs.slice(0, top.length) : dir;
    const file = abs.slice(root.length + 1).replaceAll("\\", "/");
    const tab = panes().find((p) => p.terminal === this.terminal)?.tab;
    const space = spaces().find((s) => s.tabs.some((x) => x.id === tab)) ?? spaces().find((s) => s.active);
    if (!space) return;
    const tabs = shared("file.tabs") ?? {};
    const same = panes().find((p) => p.mod === "file-view" && space.tabs.some((x) => x.id === p.tab)
      && tabs[p.pane]?.root?.toLowerCase() === root.toLowerCase() && tabs[p.pane]?.file === file);
    if (same) run("tab.select", { id: same.tab });
    else run("tab.new", { space: space.id, name: file.split("/").pop(), mod: "file-view", props: { root, file, changes: true } });
  }

  openLink(href, cx) {
    const pr = href.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/);
    const ticket = href.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/);
    const issue = shared("tasks.integrations")?.linear !== false && href.match(/^https:\/\/linear\.app\/[^/]+\/issue\/([A-Z][A-Z0-9]+-\d+)/i);
    const target = pr ? { kind: "pr", url: pr[0] } : ticket ? { kind: "ticket", key: ticket[1], url: href }
      : issue ? { kind: "linear", key: issue[1].toUpperCase(), url: href } : null;
    if (!target) { this.openPage(href, cx); return; }
    const open = Date.now() - (shared("tasks.board")?.at ?? 0) < 40000; // the board's lease
    setShared("tasks.request", { target: { targets: [target] }, at: Date.now() });
    if (!open) run("mod.open", { name: "tasks" });
  }

  openPage(href, cx) {
    try { cx?.open_url(href); } catch { /* no way left to open it */ }
  }

  prUrl(text) {
    const n = Number(text.split("#")[1]);
    const repo = text.split("#")[0];
    const hit = Object.values(this.agg.prs ?? {}).find((p) => p.number === n && (!repo || p.repo === repo));
    return hit?.url?.startsWith("https://") ? hit.url : null;
  }

  // URLs of the PRs that GitHub reports as conflicting, from the Tasks snapshot, read once a minute.
  conflicting() {
    if (!this.conflictSet || Date.now() - this.conflictSet.at > 60000) {
      const snap = shared("tasks.snapshot");
      const urls = [snap?.mine, snap?.review, snap?.reviewed].flatMap((l) => l ?? []).filter((p) => p.conflicts || p.mergeable === "CONFLICTING").map((p) => p.url);
      this.conflictSet = { at: Date.now(), urls: new Set(urls) };
    }
    return this.conflictSet.urls;
  }

  // tasks.snapshot is ~200 KB: reading it per ticket key stalled the render ("interrupted"),
  // so the Jira base is looked up once a minute.
  ticketUrl(key) {
    if (LINEAR_KEY.test(key)) return linearUrl(key);
    if (!this.jira || Date.now() - this.jira.at > 60000) {
      const snap = shared("tasks.snapshot");
      this.jira = { at: Date.now(), base: snap?.tickets?.find((x) => x.url)?.url?.replace(/\/browse\/.*$/, "") ?? null };
    }
    return this.jira.base?.startsWith("https://") ? `${this.jira.base}/browse/${key}` : null;
  }

  // Markdown blocks: fences, tables, headings, lists, quotes, paragraphs.
  rich(t, text, id) {
    const lines = text.replace(/\r/g, "").split("\n");
    const blocks = [];
    let para = [];
    const flush = () => { if (para.length) { blocks.push(this.inline(t, para.join(" "), `${id}-p${blocks.length}`)); para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flush();
        const code = [];
        for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
        blocks.push(v_flex().id(`${id}-c${blocks.length}`).p(8).rounded(6).bg(t.chrome).border_1().border_color(t.border)
          .font_family("Cascadia Mono").text_size(11.5).text_color(t.muted).overflow_x_scroll()
          .children(code.map((l, j) => div().id(`${id}-c${blocks.length}-${j}`).whitespace_nowrap().child(l || " "))));
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flush();
        const rows = [];
        for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
          if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) continue;
          rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim()));
        }
        i--;
        blocks.push(this.table(t, rows, `${id}-t${blocks.length}`));
        continue;
      }
      const h = line.match(/^#{1,4}\s+(.*)$/);
      if (h) { flush(); blocks.push(this.inline(t, h[1], `${id}-h${blocks.length}`, { color: t.accent, bold: true })); continue; }
      const li = line.match(/^(\s*)([-*]|\d+[.)])\s+(.*)$/);
      if (li) {
        flush();
        const mark = /\d/.test(li[2]) ? li[2] : "•";
        blocks.push(h_flex().id(`${id}-l${blocks.length}`).items_start().gap(6).pl(li[1].length * 4)
          .child(div().flex_none().text_color(t.accent).child(mark))
          .child(div().flex_1().min_w(0).child(this.inline(t, li[3], `${id}-l${blocks.length}-x`))));
        continue;
      }
      const q = line.match(/^>\s?(.*)$/);
      if (q) { flush(); blocks.push(div().id(`${id}-q${blocks.length}`).pl(8).border_l(2).border_color(t.accent).child(this.inline(t, q[1], `${id}-q${blocks.length}-x`, { color: t.muted }))); continue; }
      if (!line.trim()) { flush(); continue; }
      para.push(line.trim());
    }
    flush();
    return v_flex().id(id).gap(6).min_w(0).children(blocks);
  }

  table(t, allRows, id) {
    const rows = allRows.slice(0, 25); // a header and 24 rows; longer tables are cut
    if (!rows.length) return div();
    const cols = Math.max(...rows.map((r) => r.length));
    return v_flex().id(id).rounded(6).border_1().border_color(t.border).overflow_hidden().min_w(0)
      .children(rows.map((r, i) => h_flex().id(`${id}-r${i}`).items_start().min_w(0)
        .bg(i === 0 ? t.chrome : i % 2 ? t.background : t.surface)
        .children(Array.from({ length: cols }, (_, j) => div().flex_1().min_w(0).px(8).py(4)
          .when(j > 0, (el) => el.border_l(1).border_color(t.border))
          .child(this.inline(t, r[j] ?? "", `${id}-r${i}-${j}`, i === 0 ? { color: t.muted, bold: true } : {}))))));
  }

  // ---- copy and select ----

  // A small "Copy" that says "Copied" until the next redraw after a moment.
  copyBtn(t, key, text, label = "Copy") {
    const done = this.copied?.key === key && Date.now() - this.copied.at < 2000;
    return div().id(`copy-${key}`).flex_none().px(6).rounded(4).text_size(11).cursor_pointer()
      .text_color(done ? t.done : t.dim).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .tooltip("Copy to the clipboard")
      .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(text); this.copied = { key, at: Date.now() }; this.refresh(cx); cx.timer.after(2100, (cx) => this.refresh(cx)); })
      .child(done ? "Copied" : label);
  }

  // Under a message: Copy (the text without markdown backticks).
  actions(t, id, text) {
    return h_flex().id(`${id}-act`).justify_end().gap(4).child(this.copyBtn(t, id, plainCopy(text)));
  }

  // Messages are selectable markdown text. PR numbers and ticket keys become links that open in
  // herdr (openLink); the word-by-word colored view could not be selected across words.
  selectable(id, text) {
    const view = (key, md) => TextView.markdown(key, md).selectable(true).on_link_click((url, cx) => this.openLink(url, cx));
    const parts = codeBlocks(text);
    if (parts.length === 1 && parts[0].code === undefined) return view(`${id}-sel`, this.linkify(text));
    // Each code block is its own view, so it can carry a Copy button for that block alone.
    const t = theme();
    return v_flex().gap(8).children(parts.map((part, k) => {
      if (part.code === undefined) return view(`${id}-sel-${k}`, this.linkify(part.md));
      const fence = "`".repeat(Math.max(3, ...(part.code.match(/`+/g) ?? []).map((x) => x.length + 1)));
      return div().relative().ml(Math.min(part.indent, 8) * 7)
        .child(view(`${id}-sel-${k}`, `${fence}${part.lang}\n${part.code}\n${fence}`))
        .child(div().absolute().top(4).right(4).rounded(4).bg(t.raised).child(this.copyBtn(t, `${id}-code-${k}`, part.code)));
    }));
  }

  // "#1678", "RP_25_Backend#1678" and "RIPPLE-4614" as markdown links, outside code and links.
  linkify(text) {
    let fence = false;
    return text.split("\n").map((line) => {
      if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return line; }
      if (fence) return line;
      return line.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part : part
        .replace(/(?<![[\w/#.-])((?:[A-Za-z][\w.-]*[A-Za-z0-9])?#\d+)\b(?!\]\()/g, (m) => { const u = this.prUrl(m); return u ? `[${m}](${u})` : m; })
        .replace(/(?<![[\w/.-])([A-Z][A-Z0-9]+-\d+)\b(?!\]\()/g, (m) => {
          const u = /^(UTF|ISO|SHA|RFC|TLS|HTTP|CVE)-/.test(m) ? null : this.ticketUrl(m);
          return u ? `[${m}](${u})` : m;
        }))).join("");
    }).join("\n");
  }

  // An open tool row: the whole command (8 lines, then "Show all"), then the first output lines.
  // Both are selectable text, so a command can be copied by hand too.
  toolBody(t, it, r, id) {
    const CMD_LINES = 8;
    // A permission answered "No" comes back as a long instruction to Claude, not as output.
    const declined = r.err && /^The user doesn't want to proceed with this tool use/.test(r.head[0] ?? "");
    const cmd = String(it.detail ?? "");
    const lines = cmd.split("\n");
    const all = this.open.has(`${id}-cmdall`);
    const shown = all ? cmd : lines.slice(0, CMD_LINES).join("\n");
    const fence = (text) => "```\n" + text.replace(/```/g, "` ` `") + "\n```";
    return v_flex().px(10).py(6).gap(4).bg(t.chrome).rounded_b(6).text_size(11)
      .when(Boolean(cmd), (el) => el
        .child(h_flex().justify_between().items_center()
          .child(div().text_size(10.5).text_color(t.dim).child(`${it.input ? "Input" : "Command"}${lines.length > 1 ? ` · ${lines.length} lines` : ""}`))
          .child(this.copyBtn(t, `${id}-cmd2`, cmd, it.input ? "Copy input" : "Copy command")))
        .child(div().text_color(t.ansi3).child(TextView.markdown(`${id}-cmdtext`, fence(shown)).selectable(true)))
        .when(lines.length > CMD_LINES, (x) => x.child(div().id(`${id}-cmdmore`).text_size(11.5).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { all ? this.open.delete(`${id}-cmdall`) : this.open.add(`${id}-cmdall`); this.refresh(cx); })
          .child(all ? "Show less" : `Show all ${lines.length} lines`))))
      .child(div().text_color(r.err ? t.blocked : t.muted)
        .child(TextView.markdown(`${id}-out`, fence(declined ? "You declined this." : r.head.join("\n") || " ")).selectable(true)))
      .when(r.more > 0 && !declined, (x) => x.child(div().text_color(t.dim).child(`+${r.more} more lines`)));
  }

  // Images in a message or a tool result, framed as Claude Code draws them. Each picture gets its
  // fitted size up front: the list measures the row before the picture loads, and an unsized image
  // paints at full size over the rows below. A click opens the file full size in the system viewer.
  thumbs(t, id, pics) {
    const rel = (p) => (p.startsWith(`${appHome()}/`) ? p.slice(appHome().length + 1) : p);
    const abs = (p) => (/^(\/|[A-Za-z]:[\\/])/.test(p) ? p : `${appHome()}/${p}`);
    return h_flex().flex_wrap().gap(8).children(pics.slice(0, 4).map(picOf).map((pic, k) => {
      const size = fitPic(pic);
      return div().id(`${id}-img${k}`).flex_none().p(PIC_PAD).rounded(6).border_1().border_color(t.input).bg(t.background).overflow_hidden()
        .cursor_pointer().hover((s) => s.border_color(t.accent)).tooltip("Open full size")
        .on_click((_e, cx) => this.openPage(`file://${abs(pic.p).replace(/\\/g, "/").replace(/^(?=[A-Za-z]:)/, "/")}`, cx))
        .child(div().w(size.w).h(size.h).overflow_hidden().rounded(4).child(image(rel(pic.p)).w(size.w).h(size.h)));
    }));
  }

  // ---- items ----

  item(t, it, i, results, answers, compact) {
    const id = `it-${i}`;
    // Over the word budget: one cheap line that opens the message on click.
    if (compact && ["user", "peer", "asst", "recap"].includes(it.k) && !this.open.has(id)) {
      const who = it.k === "user" ? "You" : it.k === "peer" ? it.from : it.k === "recap" ? "While you were away" : "Claude";
      return h_flex().id(id).gap(8).px(14).py(5).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
        .border_b(1).border_color(t.border).on_click((_e, cx) => { this.open.add(id); this.refresh(cx); })
        .child(div().flex_none().font_weight(700).text_color(it.k === "peer" ? t.accent : it.k === "user" ? t.foreground : t.muted).child(who))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(String(it.text).replace(/\s+/g, " ").slice(0, 300)))
        .child(div().flex_none().text_color(t.dim).child(clock(it.t)));
    }
    if (it.k === "user") {
      // Images pasted into a message (herdr's terminal paste or the Reader's) show as thumbnails.
      const pics = (it.pics ?? [...it.text.matchAll(/(?:[A-Za-z]:[\\/]|(?<![\w.:/])\/)[^\s"'<>|]+?\.(?:png|jpe?g|gif|webp)\b/gi)].map((m) => m[0])).slice(0, 4);
      return v_flex().id(id).gap(3).px(14).py(9).bg(t.surface).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).text_size(11).text_color(t.dim).child(div().text_color(t.foreground).font_weight(700).child("You")).child(clock(it.t)))
        .when(pics.length > 0, (el) => el.child(this.thumbs(t, id, pics)))
        .child(this.selectable(id, it.text.length > 1200 && !this.open.has(`${id}-all`) ? `${it.text.slice(0, 1200)}…` : it.text))
        .when(it.text.length > 1200 && !this.open.has(`${id}-all`), (el) => el.child(div().id(`${id}-more`).text_size(11.5).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { this.open.add(`${id}-all`); this.refresh(cx); }).child("Show all")))
        .child(this.actions(t, id, it.text));
    }
    if (it.k === "peer") {
      return v_flex().id(id).gap(3).px(14).py(9).border_l(3).border_color(t.accent).bg(t.surface).border_b(1)
        .child(h_flex().gap(8).text_size(11).text_color(t.dim).child(div().text_color(t.accent).font_weight(700).child(it.from)).child(it.pasted ? "pasted by you" : "message from another agent").child(clock(it.t)))
        .child(this.selectable(id, it.text.length > 1500 && !this.open.has(`${id}-all`) ? `${it.text.slice(0, 1500)}…` : it.text))
        .when(it.text.length > 1500 && !this.open.has(`${id}-all`), (el) => el.child(div().id(`${id}-more`).text_size(11.5).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { this.open.add(`${id}-all`); this.refresh(cx); }).child("Show all")))
        .child(this.actions(t, id, it.text));
    }
    if (it.k === "asst") {
      const long = it.text.length > LONG && !this.open.has(id);
      const text = long ? `${it.text.slice(0, LONG)}…` : it.text;
      return v_flex().id(id).gap(4).px(14).py(7)
        .when(Boolean(it.shape), (el) => el.child(this.shapeHead(t, it.shape, id)))
        .child(this.selectable(id, text))
        .when(long, (el) => el.child(div().id(`${id}-more`).text_size(11.5).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { this.open.add(id); this.refresh(cx); }).child(`Show more (${(it.text.length - LONG).toLocaleString()} characters)`)))
        .child(this.actions(t, id, it.text));
    }
    if (it.k === "tool") {
      const r = results.get(it.id);
      const isOpen = this.open.has(id) || (r?.err && !this.open.has(`${id}-shut`));
      const mark = !r ? div().text_color(t.working).child("…") : r.err ? div().text_color(t.blocked).child("✗") : div().text_color(t.done).child("✓");
      return v_flex().id(id).mx(14).my(2)
        .child(h_flex().id(`${id}-row`).gap(8).px(8).py(3).rounded(6).bg(t.chrome).border_1().border_color(r?.err ? t.blocked : t.border)
          .text_size(11.5).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { if (isOpen) { this.open.delete(id); this.open.add(`${id}-shut`); } else { this.open.add(id); this.open.delete(`${id}-shut`); } this.refresh(cx); })
          .child(div().flex_none().text_color(t.ansi6).font_weight(700).child(it.name))
          .child(div().flex_1().min_w(0).truncate().text_color(it.file ? t.ansi6 : t.muted).child(it.file ? base(it.file) : it.label || ""))
          .when(Boolean(r?.image), (el) => el.child(div().flex_none().text_color(t.dim).child("image")))
          .when(Boolean(it.detail), (el) => el.child(this.copyBtn(t, `${id}-cmd`, it.detail)))
          .child(mark))
        .when(Boolean(r?.pics?.length), (el) => el.child(div().pt(6).pl(8).child(this.thumbs(t, `${id}-r`, r.pics))))
        .when(Boolean(isOpen && r), (el) => el.child(this.toolBody(t, it, r, id)));
    }
    if (it.k === "ask") {
      const answer = answers.get(it.id);
      return v_flex().id(id).mx(14).my(4).p(10).gap(6).rounded(8).border_1().border_color(t.accent).bg(t.surface)
        .children(it.questions.map((q, j) => v_flex().id(`${id}-q${j}`).gap(4)
          .child(div().text_color(t.foreground).font_weight(700).child(q.question))
          .children(q.options.map((o, k) => h_flex().id(`${id}-q${j}-${k}`).gap(6).items_start().text_size(12)
            .child(div().flex_none().text_color(t.accent).font_weight(700).child(String(k + 1)))
            .child(v_flex().min_w(0).child(div().text_color(t.foreground).child(o.label)).when(Boolean(o.description), (el) => el.child(div().text_color(t.dim).child(o.description))))))))
        .child(div().text_size(12).text_color(answer ? t.done : t.working).child(answer ? `✓ You answered: ${answer}` : "Waiting for your answer"));
    }
    if (it.k === "card") return this.commandCard(t, id, it);
    if (it.k === "recap") {
      return div().id(id).mx(14).my(4).px(10).py(6).rounded(7).border_1().border_color(t.border).text_size(12)
        .child(this.inline(t, `While you were away: ${it.text}`, `${id}-x`, { color: t.muted }));
    }
    if (it.k === "sys") {
      if (it.kind === "summary") {
        const isOpen = this.open.has(id);
        return v_flex().id(id).px(14).py(5).text_size(11.5).text_color(t.dim).cursor_pointer()
          .on_click((_e, cx) => { isOpen ? this.open.delete(id) : this.open.add(id); this.refresh(cx); })
          .child(`Summary of the earlier conversation (${it.text.split(/\s+/).length.toLocaleString()} words) · ${isOpen ? "hide" : "show"}`)
          .when(isOpen, (el) => el.child(div().pt(6).child(this.selectable(id, it.text))));
      }
      if (it.kind === "cmd" && it.local && (it.out || it.md)) return this.commandCard(t, id, it);
      if (it.kind === "cmd") {
        const name = it.name ?? it.text.split(" ")[0];
        const args = it.args ?? it.text.slice(name.length).trim();
        return h_flex().id(id).gap(8).px(14).py(5).items_center().text_size(11.5).text_color(t.dim)
          .child(div().flex_none().px(7).py(1).rounded(5).bg(t.raised).border_1().border_color(t.accent).text_color(t.accent).font_family("Cascadia Mono").font_weight(600).child(name))
          .when(Boolean(args), (el) => el.child(div().min_w(0).truncate().text_color(t.foreground).tooltip(args).child(args)))
          .child(div().flex_none().child(clock(it.t)));
      }
      const glyph = { compact: "✂", task: it.ok === false ? "✗" : "✓", cmd: "›", interrupt: "■" }[it.kind] ?? "·";
      const tone = it.kind === "task" ? (it.ok === false ? t.blocked : t.done) : t.dim;
      return h_flex().id(id).gap(8).px(14).py(4).text_size(11.5).text_color(t.dim)
        .when(it.kind === "compact", (el) => el.justify_center().border_t(1).border_b(1).border_color(t.border).py(7))
        .child(div().text_color(tone).child(glyph)).child(div().min_w(0).truncate().child(it.text)).child(div().text_color(t.dim).child(clock(it.t)));
    }
    return null;
  }

  // A reply's ASK / NEXT / DONE chips, then every question it asks, pinned above the text so one
  // asked mid-reply is not lost in the body (parse.mjs replyShape).
  shapeHead(t, shape, id) {
    const chip = (key, label, color, tip) => div().id(`${id}-${key}`).flex_none().px(6).rounded(4).border_1().border_color(color)
      .text_size(10.5).font_weight(700).text_color(color).tooltip(tip).child(label);
    const asks = shape.questions ?? [];
    const chips = h_flex().gap(6).items_center()
      .when(asks.length > 0, (el) => el.child(chip("ask", asks.length > 1 ? `ASK ${asks.length}` : "ASK", t.blocked,
        shape.mid ? `${shape.mid} asked before the last line` : "Asks on the last line")))
      .when(Boolean(shape.next), (el) => el.child(chip("next", "NEXT", t.accent, shape.next))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(shape.next)))
      .when(Boolean(shape.done), (el) => el.child(chip("done", "DONE", t.done, "The reply opens with its outcome")));
    if (!asks.length) return chips;
    return v_flex().gap(4).p(8).rounded(6).border_1().border_color(t.blocked).bg(t.surface)
      .child(chips)
      .children(asks.map((q, k) => h_flex().id(`${id}-q${k}`).gap(6).items_start().text_size(12.5)
        .child(div().flex_none().text_color(t.blocked).font_weight(700).child("?"))
        .child(div().flex_1().min_w(0).child(this.inline(t, q.text, `${id}-qt${k}`, { bold: true })))));
  }

  // The view of a built-in command: its recorded output, or what the Reader knows itself when
  // Claude Code records nothing for it (the DIALOGS).
  commandCard(t, id, it) {
    const line = (k, v) => v == null ? null : h_flex().gap(8).text_size(12).child(div().flex_none().w(110).text_color(t.dim).child(k)).child(div().min_w(0).text_color(t.foreground).child(String(v)));
    const note = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    const fold = (label, body) => {
      const isOpen = this.open.has(id);
      return v_flex().gap(6)
        .child(div().id(`${id}-more`).text_size(11.5).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { isOpen ? this.open.delete(id) : this.open.add(id); this.refresh(cx); }).child(isOpen ? "Show less" : label))
        .when(isOpen, (el) => el.child(body()));
    };
    const built = "The Reader built this card. Claude Code keeps no record of this command.";
    const body = [];
    if (it.name === "/usage" || it.name === "/cost") {
      const bar = (label, w) => {
        if (!w) return line(label, "no data");
        const pct = Math.round(w.used_percentage ?? 0);
        const fill = pct >= 80 ? t.blocked : pct >= 50 ? t.working : t.accent;
        const mins = Math.max(0, Math.round((w.resets_at * 1000 - Date.parse(it.t)) / 60000));
        const left = mins >= 1440 ? `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h` : mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
        const end = new Date(w.resets_at * 1000);
        const when = `${end.toDateString() === new Date(it.t).toDateString() ? "" : `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][end.getDay()]} `}${clock(end.toISOString())}`;
        return h_flex().gap(8).items_center().text_size(12)
          .child(div().flex_none().w(110).text_color(t.dim).child(label))
          .child(div().flex_none().w(140).h(6).rounded_full().bg(t.border).overflow_hidden().child(div().h_full().rounded_full().bg(fill).w(Math.max(2, (140 * Math.min(100, pct)) / 100))))
          .child(div().flex_none().font_weight(600).text_color(pct >= 50 ? fill : t.foreground).child(`${pct}%`))
          .child(div().min_w(0).text_color(t.dim).child(`resets in ${left} (${when})`));
      };
      const d = it.data ?? {};
      if (d.limits) body.push(bar("5 hour limit", d.limits.five_hour), bar("7 day limit", d.limits.seven_day));
      else body.push(note("No plan usage on file (data/reader/usage.json)."));
      if (d.limits && d.at && Date.parse(it.t) - d.at > 30 * 60000) body.push(note(`Plan usage as of ${clock(new Date(d.at).toISOString())}.`));
      const c = d.cost;
      if (c) body.push(line("This session", `$${c.usd.toFixed(2)} at API prices · ${Math.round(c.api / 60000)} min of API time · +${c.added} / -${c.removed} lines`));
      body.push(note(`${built} The "last 24h" breakdown shows only in the terminal dialog.`));
    } else if (it.name === "/status") {
      const d = it.data ?? {};
      body.push(line("Session", d.title), line("Session ID", d.session), line("Folder", d.cwd), line("Model", d.model), line("Permission mode", d.mode), line("Claude Code", d.cc));
      body.push(note(`${built} Login and MCP lines show only in the terminal dialog.`));
    } else if (it.name === "/mcp") {
      body.push(note("Claude Code keeps no record of /mcp. The server list is a dialog in the terminal."));
    } else if (it.name === "/help") {
      const list = this.helpList ?? [];
      body.push(note(`${list.length} commands and skills in this chat. Type / in the message box for the menu.`));
      if (list.length) body.push(fold("Show all commands", () => v_flex().gap(1).children(list.map((c) => h_flex().gap(8).text_size(11.5)
        .child(div().flex_none().w(190).truncate().font_family("Cascadia Mono").text_color(t.accent).child(`/${String(c.name).replace(/^\//, "")}`))
        .child(div().min_w(0).truncate().text_color(t.dim).child(c.desc ?? ""))))));
      body.push(note(built));
    } else if (it.md) {
      // /context: the summary and the category table; the long tool, agent and skill tables fold.
      const cut = it.md.indexOf("\n### ", it.md.indexOf("\n### ") + 1);
      body.push(this.selectable(`${id}-md`, cut > 0 ? it.md.slice(0, cut) : it.md));
      if (cut > 0) body.push(fold("Show tools, agents and skills", () => this.selectable(`${id}-md2`, it.md.slice(cut))));
    } else {
      body.push(this.selectable(`${id}-out`, it.out));
      if (it.name === "/memory") body.push(h_flex().gap(6).children([["user", "User CLAUDE.md", `${home()}/.claude/CLAUDE.md`], ...(this.cwdSeen ? [["proj", "Project CLAUDE.md", `${this.cwdSeen}/CLAUDE.md`]] : [])]
        .map(([k, label, path]) => div().id(`${id}-${k}`).px(8).py(2).rounded(5).border_1().border_color(t.border).text_size(11.5).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openFile(path)).child(label))));
    }
    return v_flex().id(id).mx(14).my(5).rounded(7).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).px(10).py(5).items_center().border_b(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(div().flex_none().px(7).py(1).rounded(5).bg(t.raised).border_1().border_color(t.accent).text_color(t.accent).font_family("Cascadia Mono").font_weight(600).child(it.name))
        .when(Boolean(it.args), (el) => el.child(div().min_w(0).truncate().text_color(t.foreground).child(it.args)))
        .child(div().flex_none().child(clock(it.t))))
      .child(v_flex().gap(5).px(10).py(8).children(body.filter(Boolean)));
  }

  // ---- the dock: what Claude waits on, at the bottom of the chat ----

  dock(t) {
    const pane = panes().find((p) => p.terminal === this.terminal);
    const status = pane?.status ?? null;
    if (status === "working" || Date.now() - this.sentAt < 8000) return null;
    // A tall prompt must not push the buttons out of the pane: the dock is capped, its body
    // scrolls and the foot (the buttons) stays in view.
    const frame = (title, body, foot = [], gap = 8, cap = 0.6) => v_flex().id("dock").flex_none().max_h(Math.max(180, this.height * cap)).gap(8).px(14).py(10).border_t(2).border_color(t.accent).bg(t.surface)
      .child(h_flex().flex_none().gap(8).text_size(12.5).font_weight(700).text_color(t.accent).child("◆").child(title))
      .child(v_flex().id("dock-body").min_h(0).gap(gap).overflow_y_scroll().track_scroll(this.dockScroll).children(body))
      .children(foot);
    const btn = (id, label, primary, onClick) => div().id(id).px(10).py(3).rounded(6).text_size(12).cursor_pointer()
      .bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground).border_1().border_color(primary ? t.accent : t.input)
      .hover((s) => s.opacity(0.85)).on_click(onClick).child(label);
    // Claude's multiple-choice pop-up shows one question at a time in the terminal, so every
    // question is drawn here from the transcript with its own options. Send presses the pop-up's
    // keys: per question Down to the option and Enter (which moves on), then Enter on "Submit
    // answers" when there was more than one. Multi-select questions use the screen mirror below.
    const ask = this.waiting.ask;
    if (ask && ask.questions.length && !ask.questions.some((q) => q.multi)) {
      if (this.askId !== ask.id) { this.askId = ask.id; this.askPicks = {}; }
      const picks = this.askPicks;
      const ready = ask.questions.every((_q, j) => picks[j] !== undefined);
      const submit = (_e, cx) => {
        if (!ready) return;
        const keys = [];
        ask.questions.forEach((_q, j) => { for (let d = 0; d < picks[j]; d++) keys.push("down"); keys.push("enter"); });
        if (ask.questions.length > 1) keys.push("enter");
        exec("hc", ["keys", this.terminal, ...keys]);
        this.sentAt = Date.now();
        this.refresh(cx);
      };
      return frame(ask.questions.length > 1 ? `Claude asks ${ask.questions.length} questions` : "Claude asks", [
        ...ask.questions.map((q, j) => v_flex().id(`aq-${j}`).gap(4)
          .child(h_flex().gap(8).items_center()
            .when(Boolean(q.header), (el) => el.child(div().flex_none().px(6).rounded(4).bg(t.raised).text_size(11).text_color(t.muted).child(q.header)))
            .child(div().flex_1().min_w(0).text_size(12.5).font_weight(600).text_color(t.foreground).child(q.question)))
          .children(q.options.map((o, k) => h_flex().id(`aq-${j}-${k}`).gap(8).items_start().px(8).py(4).rounded(6).cursor_pointer()
            .border_1().border_color(picks[j] === k ? t.accent : t.input).bg(picks[j] === k ? t.selected : t.background)
            .hover((st) => st.border_color(t.accent))
            .on_click((_e, cx) => { this.askPicks = { ...this.askPicks, [j]: k }; this.refresh(cx); })
            .child(div().flex_none().text_color(t.accent).font_weight(700).child(String(k + 1)))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(12.5).text_color(t.foreground).child(o.label))
              .when(Boolean(o.description), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(o.description))))))),
      ], [
        h_flex().flex_none().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim)
            .child(ready ? "Ready to send" : `${ask.questions.filter((_q, j) => picks[j] !== undefined).length} of ${ask.questions.length} answered`))
          .child(btn("ask-term", "Other answer in terminal", false, () => this.showTerminal(true)))
          .child(btn("ask-send", "Send answers", ready, submit)),
      ]);
    }
    // A prompt drawn in the terminal (permission, multi-select): its question and one button per
    // option it really has. A press moves the cursor to that option and presses Enter. The screen
    // itself is one click away; when no options can be read, the key pad below stays.
    if (status === "blocked" || this.waiting.ask) {
      const key = (id, label, k, primary) => btn(`k-${id}`, label, primary, () => this.keys(k));
      const prompt = readPrompt(this.screen, this.screenRaw);
      if (prompt) {
        const choose = (i, cx) => this.choosePrompt(prompt, i, cx);
        // The next question of a pop-up starts at its top, not where the last one was scrolled to.
        if (this.dockFor !== prompt.question) { this.dockFor = prompt.question; this.dockScroll.scroll_to_item(0); }
        const showScreen = this.open.has("dock-screen");
        const plan = this.plan;
        const question = div().flex_none().text_size(13).font_weight(600).text_color(t.foreground).child(prompt.question);
        const request = plan || prompt.ask || this.waiting.ask ? null : this.permissionRequest(prompt);
        const flat = (x) => x.replace(/[\s\u2502]+/g, "");
        const context = request ? prompt.context.filter((l) => !flat(request.text).includes(flat(l))) : prompt.context;
        const rows = prompt.options.map((o, i) => h_flex().id(`po-${i}`).flex_none().gap(10).items_start().w_full().px(10).py(o.action || plan ? 4 : 7).rounded(7).cursor_pointer()
          .border_1().border_color(o.current ? t.accent : t.input).bg(o.checked ? t.selected : t.background).hover((st) => st.border_color(t.accent).bg(t.hover))
          .on_click((_e, cx) => choose(i, cx))
          .child(div().flex_none().text_color(t.accent).font_weight(700).child(o.action ? "\u2192" : o.checked === undefined ? String(o.n) : o.checked ? "\u2611" : "\u2610"))
          .child(v_flex().flex_1().min_w(0)
            .child(div().text_size(12.5).text_color(t.foreground).child(o.label))
            .when(Boolean(o.more), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(o.more)))));
        // A plan is long and its few answers are short: the plan scrolls, the answers stay in view.
        return frame(plan ? "Claude wrote a plan" : prompt.ask || this.waiting.ask ? "Claude asks you to choose" : "Claude needs your permission", [
          ...(plan ? [v_flex().id("plan").p(10).rounded(6).bg(t.background).border_1().border_color(t.border).child(this.selectable("plan", plan.text))] : []),
          ...(request ? [this.requestBlock(t, request)] : []),
          ...(plan || prompt.review ? [] : context).map((l, j) => div().id(`pc-${j}`).text_size(12).text_color(t.muted).child(l)),
          ...(prompt.tabs?.length > 1 ? [h_flex().flex_wrap().gap(6).children(prompt.tabs.map((x, j) => div().id(`pt-${j}`).px(6).rounded(4).bg(t.raised)
            .text_size(11).text_color(x.done ? t.done : t.muted).child(`${x.done ? "\u2611" : "\u2610"} ${x.label}`)))] : []),
          ...(plan ? [] : [question]),
          ...(prompt.review ? prompt.context : []).map((l, j) => div().id(`pr-${j}`).text_size(12).text_color(/^\u2192/.test(l) ? t.foreground : t.muted).child(l)),
          ...(prompt.multi ? [div().text_size(11.5).text_color(t.dim).child(`Tick the answers, then press ${prompt.options.find((o) => o.action)?.label ?? "Next"}.`)] : []),
          ...(plan ? [] : rows),
          ...(showScreen ? [v_flex().id("screen").p(8).rounded(6).bg(t.chrome).border_1().border_color(t.border).font_family("Cascadia Mono").text_size(11)
            .text_color(t.muted).overflow_x_scroll().children(this.screen.slice(-30).map((l, j) => div().id(`sc-${j}`).whitespace_nowrap().child(l)))] : []),
        ], [
          ...(plan ? [question, ...rows] : []),
          h_flex().flex_none().flex_wrap().gap(6)
            .when(prompt.esc, (el) => el.child(key("esc", "Cancel (Esc)", "esc")))
            .when(prompt.tab, (el) => el.child(key("tab", "Amend (Tab)", "tab")))
            .child(btn("scr", showScreen ? "Hide terminal text" : "Terminal text", false, (_e, cx) => { showScreen ? this.open.delete("dock-screen") : this.open.add("dock-screen"); this.refresh(cx); }))
            .child(btn("term", "Show terminal", false, () => this.showTerminal(true))),
        ], 8, plan ? 0.8 : 0.6);
      }
      // No options could be read: the screen text itself, opened at its end (where the options are).
      const raw = (this.screen ?? ["Reading the prompt..."]).map((l) => l.replace(/([\u2500-\u257f\-=])\1{39,}/g, (m) => m.slice(0, 40)));
      if (this.screen && !this.dockBottomed) { this.dockBottomed = true; this.dockScroll.scroll_to_item(raw.length - 1); }
      return frame(this.waiting.ask ? "Claude asks you to choose" : "Claude needs your permission",
        raw.map((l, j) => div().id(`sc-${j}`).px(8).bg(t.chrome).font_family("Cascadia Mono").text_size(11.5).text_color(t.foreground).child(l)), [
        h_flex().flex_none().flex_wrap().gap(6)
          .child(key("1", "1", "1", true)).child(key("2", "2", "2")).child(key("3", "3", "3")).child(key("4", "4", "4"))
          .child(key("up", "\u2191", "up")).child(key("down", "\u2193", "down")).child(key("tab", "Tab", "tab"))
          .child(key("enter", "Enter", "enter", true)).child(key("esc", "Esc", "esc"))
          .child(btn("term", "Show terminal", false, () => this.showTerminal(true))),
      ], 0);
    }
    const q = this.waiting.question;
    if (!q) return null;
    // One question with numbered options ("One answer is still open: 1. ... 2. ..."): tap to send.
    if (q.single && q.numbered?.[0]?.options.length) {
      const x = q.numbered[0];
      return frame("Claude is waiting on you", [
        this.inline(t, x.q, "dq-text"),
        ...x.options.map((o) => h_flex().id(`so-${o.n}`).gap(8).items_center().px(8).py(5).rounded(6).cursor_pointer()
          .border_1().border_color(t.input).bg(t.background).hover((s) => s.border_color(t.accent))
          .on_click((_e, cx) => this.send(String(o.n), cx))
          .child(div().flex_none().text_color(t.accent).font_weight(700).child(String(o.n)))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(o.label))),
      ]);
    }
    if (q.numbered?.length) {
      const draft = q.numbered.map((x) => `${x.n}. ${this.picks[x.n] ?? "…"}`).join(" ");
      const ready = q.numbered.every((x) => this.picks[x.n]);
      return frame(`Claude is waiting on you · ${q.numbered.length} questions`, [
        // Each question: its own options as numbered toggles (the agent's "- 1: ..." list), else yes/no.
        ...q.numbered.map((x) => v_flex().id(`nq-${x.n}`).gap(3)
          .child(h_flex().gap(8).items_center().text_size(12.5)
            .child(div().flex_none().text_color(t.accent).font_weight(700).child(String(x.n)))
            .child(div().flex_1().min_w(0).text_color(t.foreground).child(x.q))
            .child(h_flex().flex_none().rounded(5).border_1().border_color(t.input).overflow_hidden()
              .children((x.options.length ? x.options.map((o) => String(o.n)) : ["yes", "no"]).map((v) => div().id(`nq-${x.n}-${v}`).px(8).text_size(11.5).cursor_pointer()
                .bg(this.picks[x.n] === v ? t.accent : t.background).text_color(this.picks[x.n] === v ? t.accent_foreground : t.muted)
                .tooltip(x.options.find((o) => String(o.n) === v)?.label ?? v)
                .on_click((_e, cx) => { this.picks = { ...this.picks, [x.n]: v }; this.refresh(cx); }).child(v)))))
          .children(x.options.map((o) => div().id(`nqo-${x.n}-${o.n}`).pl(18).text_size(11.5)
            .text_color(this.picks[x.n] === String(o.n) ? t.foreground : t.muted).child(`${o.n}  ${o.label}`)))),
      ], [
        h_flex().flex_none().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().font_family("Cascadia Mono").text_size(11.5).text_color(t.muted).child(draft))
          .child(btn("edit", "Reply in chat", false, () => this.goToChat()))
          .child(btn("send", "Send answers", ready, (_e, cx) => { if (ready) this.send(draft, cx); })),
      ]);
    }
    // Every question the reply asked, so one asked mid-reply shows here too.
    const asked = q.all?.length > 1
      ? q.all.map((x, k) => h_flex().id(`dq-${k}`).gap(6).items_start().child(div().flex_none().text_color(t.blocked).font_weight(700).child("?")).child(div().flex_1().min_w(0).child(this.inline(t, x.text, `dq-text-${k}`))))
      : [this.inline(t, q.text, "dq-text")];
    const title = q.all?.length > 1 ? `Claude is waiting on you · ${q.all.length} questions` : "Claude is waiting on you";
    if (q.open) {
      return frame(title, [
        ...asked,
        ...(q.choices ?? []).map((o) => h_flex().id(`co-${o.n}`).gap(8).items_center().px(8).py(5).rounded(6).cursor_pointer()
          .border_1().border_color(t.input).bg(t.background).hover((st) => st.border_color(t.accent))
          .on_click((_e, cx) => this.send(o.send, cx))
          .child(div().flex_none().text_color(t.accent).font_weight(700).child(String(o.n)))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(o.label))),
      ], [
        h_flex().flex_none().gap(6).child(btn("reply", "Reply in chat", true, () => this.goToChat())),
      ]);
    }
    return frame(title, asked, [
      h_flex().flex_none().gap(6)
        .child(btn("yes", "Yes", true, (_e, cx) => this.send("yes", cx)))
        .child(btn("no", "No", false, (_e, cx) => this.send("no", cx)))
        .child(btn("reply", "Reply in chat", false, () => this.goToChat())),
    ]);
  }

  // ---- this agent: decisions, running, touched ----

  side(t) {
    const head = (text, n) => h_flex().justify_between().text_size(10.5).font_weight(700).text_color(t.dim).child(text.toUpperCase()).child(n === undefined ? "" : String(n));
    const decisions = [...(this.agg.decisions ?? [])].reverse().slice(0, 8);
    const running = Object.entries(this.agg.running ?? {});
    const all = this.sidePrs();
    const stackOf = (p) => this.stacks?.[p.url];
    const prs = all.filter((p) => !stackOf(p));
    // A stack's PRs together under a "Stack" line, bottom first, each with its place ("1/2").
    const stacks = new Map();
    for (const p of all) if (stackOf(p)) stacks.set(stackOf(p).number, [...(stacks.get(stackOf(p).number) ?? []), p]);
    const tickets = (this.agg.tickets ?? []).slice(-6);
    const files = (this.agg.files ?? []).slice(-8);
    const chip = (id, text, color, href) => div().id(id).px(6).rounded(5).bg(t.raised).border_1().border_color(t.border).text_size(11)
      .text_color(color).font_family("Cascadia Mono").when(Boolean(href), (el) => el.cursor_pointer().tooltip(href).on_click((_e, cx) => this.openLink(href, cx))).child(text);
    const conflicting = this.conflicting();
    const prChip = (id, p) => !conflicting.has(p.url) ? chip(id, `${p.repo}#${p.number}`, t.accent, p.url) : h_flex().flex_wrap().gap(3).items_center().max_w_full()
      .child(chip(id, `${p.repo}#${p.number}`, t.accent, p.url))
      .child(div().id(`${id}-cf`).flex_none().px(5).rounded(5).border_1().border_color(t.blocked).text_size(10.5).text_color(t.blocked).tooltip("This PR has merge conflicts with its base branch").child("Conflicts"));
    return v_flex().id("side").w(220).h_full().flex_none().gap(10).p(10).border_l(1).border_color(t.border).bg(t.chrome).overflow_y_scroll()
      .child(head("Decisions in this chat", this.agg.decisions?.length ?? 0))
      .child(v_flex().gap(6).children(decisions.length ? decisions.map((d, i) => v_flex().id(`d-${i}`).text_size(11.5)
        .child(h_flex().gap(6).child(div().flex_none().text_color(t.dim).child(clock(d.t))).child(div().min_w(0).truncate().text_color(t.foreground).tooltip(d.q).child(d.a)))
        .child(div().pl(42).truncate().text_color(t.dim).child(d.q))) : [div().text_size(11.5).text_color(t.dim).child("None yet")]))
      .child(head("Running", running.length))
      .child(v_flex().gap(4).children(running.length ? running.map(([k, r]) => h_flex().id(`run-${k}`).gap(6).text_size(11.5).text_color(t.muted)
        .child(svg(ICON("spinner")).size(10).flex_none().text_color(t.working).when(!shared("ui.calm"), (el) => el.spin(900))).child(div().min_w(0).truncate().child(r.label))) : [div().text_size(11.5).text_color(t.dim).child("Nothing")]))
      .child(head("Touched in this chat"))
      .children([...stacks.values()].map((group) => {
        group.sort((a, b) => stackOf(a).at - stackOf(b).at);
        const s = stackOf(group[0]);
        return v_flex().id(`stack-${s.number}`).gap(3).pl(6).border_l(2).border_color(t.accent)
          .child(div().text_size(10.5).text_color(t.accent).tooltip(`GitHub stack ${s.number}, merged bottom up with gh stack merge`)
            .child(`Stack \u00b7 ${s.size} PRs${group.length < s.size ? ` (${group.length} here)` : ""}`))
          .children(group.map((p, i) => h_flex().id(`sp-${s.number}-${i}`).gap(5).items_center()
            .child(div().w(22).flex_none().text_size(10.5).text_color(t.dim).child(`${stackOf(p).at}/${s.size}`))
            .child(prChip(`spc-${s.number}-${i}`, p))));
      }))
      .child(h_flex().flex_wrap().gap(4)
        .children(prs.map((p, i) => prChip(`pr-${i}`, p)))
        .children(tickets.map((k, i) => chip(`tk-${i}`, k, t.ansi4, this.ticketUrl(k))))
        .children(files.map((f, i) => chip(`f-${i}`, base(f), t.ansi6, null).tooltip(`${f}\nOpen with its repo's changes`)
          .cursor_pointer().on_click(() => this.openFile(f)))));
  }

  // Which of the sidebar's PRs sit in a GitHub stack (gh stack link/submit), every 2 minutes or when
  // the list changes: url -> { number, size, at } (at 1 = the bottom, on dev).
  async readStacks(cx) {
    const prs = this.sidePrs();
    const key = prs.map((p) => p.url).join(" ");
    if (!prs.length || (key === this.stacksKey && Date.now() - (this.stacksAt ?? 0) < 120000)) return;
    this.stacksKey = key;
    this.stacksAt = Date.now();
    const parts = prs.map((p, i) => {
      const [, owner, repo] = p.url.match(/github\.com\/([^/]+)\/([^/]+)\/pull/) ?? [];
      return owner ? `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { pullRequest(number: ${Number(p.number)}) { stack { number size } stackEntry { position } } }` : "";
    });
    const r = await exec("gh", ["api", "graphql", "-f", `query={ ${parts.join(" ")} }`]).catch(() => null);
    let data;
    try { data = JSON.parse(r?.stdout ?? "").data ?? {}; } catch { return; }
    this.stacks = {};
    prs.forEach((p, i) => {
      const pr = data[`p${i}`]?.pullRequest;
      if (pr?.stack) this.stacks[p.url] = { number: pr.stack.number, size: pr.stack.size, at: pr.stackEntry?.position ?? 0 };
    });
    this.refresh(cx);
  }

  sidePrs() { return Object.values(this.agg.prs ?? {}).slice(-12).reverse(); } // newest mention first

  // Follow keeps the newest message in view only while the view is at the end: scrolling up to
  // read pauses it, scrolling back down resumes it.
  atEnd() {
    try {
      const view = this.scroll.viewport_size().height;
      return !view || this.scroll.offset().y + view >= this.scroll.content_size().height - 60;
    } catch { return true; }
  }
  sticks() { return this.follow && this.pinned !== false; }
  notePinned(cx) {
    const pinned = this.atEnd();
    if (pinned === this.pinned) return;
    this.pinned = pinned;
    // Back at the end: the window that grew while reading shrinks again.
    if (pinned && this.follow && this.shown > SHOWN) { this.shown = SHOWN; this.toBottom = true; }
    this.refresh(cx);
  }

  // Repaints this view and the retained message list.
  refresh(cx) {
    cx.notify();
    if (this.streamView) cx.notify(this.streamView);
  }

  renderStream(cx) {
    const t = theme();
    const results = new Map(this.items.filter((x) => x.k === "result").map((x) => [x.id, x]));
    const answers = new Map(this.items.filter((x) => x.k === "answer").map((x) => [x.id, x.text]));
    const visible = this.items.filter((x) => x.k !== "result" && x.k !== "answer");
    for (const c of shared(CARDS)?.[this.session] ?? []) {
      const at = visible.findIndex((x) => x.t && x.t > c.t);
      visible.splice(at < 0 ? visible.length : at, 0, { k: "card", ...c });
    }
    if (visible.some((x) => x.name === "/help")) this.helpList = this.loadCommands(cx);
    const from = Math.max(0, visible.length - this.shown);
    const status = panes().find((p) => p.terminal === this.terminal)?.status;
    const pendingRows = this.pending.map((m, i) => v_flex().id(`pend-${i}`).gap(3).px(14).py(9).bg(t.surface).border_b(1).border_color(t.border).opacity(0.7)
      .child(h_flex().gap(8).text_size(11).text_color(m.failed ? t.blocked : t.dim).child(div().text_color(t.foreground).font_weight(700).child("You"))
        .child(m.failed ? `not sent: ${m.failed}` : status === "working" && Date.now() - Date.parse(m.t) > 4000 ? "queued: Claude reads it at its next step" : "sending..."))
      .child(this.inline(t, m.text.length > 1200 ? `${m.text.slice(0, 1200)}...` : m.text, `pend-${i}-x`)));
    // Build from the newest message back and stop drawing in full once the frame has spent its
    // budget (by words and by time): older messages draw as one line each. A message drawn in
    // full stays in full, so heights do not change between redraws and the view does not jump.
    const slice = visible.slice(from);
    const started = Date.now();
    let budget = WORD_BUDGET;
    const built = [];
    for (let j = slice.length - 1; j >= 0; j--) {
      const key = `${slice[j].k}|${slice[j].t}|${slice[j].id ?? ""}|${String(slice[j].text ?? "").length}`;
      const compact = !this.full.has(key) && (budget <= 0 || Date.now() - started > RENDER_MS);
      if (!compact) {
        this.full.add(key);
        budget -= ["user", "peer", "asst", "recap"].includes(slice[j].k) ? Math.min(wordsIn(slice[j]), 400) : 4;
      }
      built.push(this.item(t, slice[j], from + j, results, answers, compact));
    }
    const rows = built.reverse().filter(Boolean).concat(pendingRows);
    // Follow scrolls to an empty marker after the last message: revealing a message taller than
    // the view only shows its top, which left the view a few scrolls short of the bottom.
    // scroll_to_item takes a real child index and is consumed after layout.
    if (this.toBottom) { this.toBottom = false; this.scroll.scroll_to_item(rows.length + (from > 0 ? 1 : 0)); }
    return v_flex().id("stream").size_full().min_h(0).overflow_y_scroll().track_scroll(this.scroll).pb(8)
      .bg(t.background).text_size(12.5).text_color(t.foreground)
      .when(from > 0, (el) => el.child(div().id("earlier").px(14).py(6).text_size(11.5).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => { this.shown += SHOWN; this.pinned = false; this.refresh(cx); })
        .child(`Show earlier (${from.toLocaleString()} more)`)))
      .children(rows)
      .child(div().id("stream-end").h(1).flex_none())
      .when(!this.items.length, (el) => el.child(div().p(14).text_size(12).text_color(t.dim)
        .child(this.sessionOf() ? "Reading the chat…" : "No Claude session in this pane yet.")));
  }

  render(cx) {
    const t = theme();
    if (this.auto) return div().size_full();
    // Shown again: draw what is in memory and read the terminal's prompt now, not at the next tick.
    { const now = this.isShown(); if (now && !this.wasShown) { cx.spawn(async (cx) => { this.refresh(cx); await this.tick(cx); }); } this.wasShown = now; }
    // A Reader in a tab that is not shown draws nothing: herdr repaints every copy on each change.
    if (!this.isShown()) return div().size_full().bg(t.background);
    if (this.stale && this.isShown()) { this.stale = false; cx.spawn(async (cx) => { await this.load(cx); }); }
    const pane = panes().find((p) => p.terminal === this.terminal);
    const status = pane?.status;
    const dock = this.dock(t);
    // The dock takes room from the messages when it opens: while following, stay on the newest.
    if (Boolean(dock) !== this.docked) {
      this.docked = Boolean(dock);
      if (this.sticks()) cx.spawn(async (cx) => { this.toBottom = true; this.refresh(cx); });
    }
    const wide = this.width >= 640;

    const header = h_flex().id("hdr").flex_none().h(34).px(12).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .child(div().flex_none().text_size(12).font_weight(700).text_color(t.accent).child("Reader"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(this.title ?? pane?.title ?? ""))
      .when(status === "working" && Boolean(this.skill), (el) => el.child(div().id("skill").flex_none().max_w(200).truncate().px(7).rounded(5).bg(t.raised).border_1().border_color(t.accent)
        .text_size(11).text_color(t.accent).font_family("Cascadia Mono").tooltip(`Running ${this.skill.name} since ${clock(this.skill.t)}`).child(this.skill.name)))
      .when(Boolean(this.usage?.model ?? this.model), (el) => el.child(this.usageChip(t)))
      .child(div().flex_none().text_size(11).text_color(status === "working" ? t.working : status === "blocked" ? t.blocked : t.dim).child(status ?? ""))
      .child(div().id("follow").flex_none().px(6).rounded(4).text_size(11).cursor_pointer()
        .bg(this.follow ? t.selected : t.chrome).text_color(this.follow ? t.foreground : t.dim)
        .tooltip(!this.follow ? "Click to follow new messages." : this.pinned === false ? "Paused while you read further up. Scroll to the end to follow again, or click to stop." : "Following new messages. Click to stop.")
        .on_click((_e, cx) => {
          this.follow = !this.follow;
          const { [this.terminal]: _was, ...rest } = shared(FOLLOW) ?? {};
          setShared(FOLLOW, this.follow ? rest : { ...rest, [this.terminal]: false });
          if (this.follow) { this.pinned = true; this.shown = SHOWN; this.toBottom = true; }
          this.refresh(cx);
        })
        .child(this.follow && this.pinned === false ? "Follow \u00b7 paused" : "Follow"))
      .child(div().id("term").flex_none().px(6).rounded(4).text_size(11).cursor_pointer().bg(t.chrome).text_color(t.muted).hover((s) => s.bg(t.hover))
        .tooltip(this.myPane()?.zoomed ? "Show the Claude terminal beside the Reader" : "Cover the terminal with the Reader")
        .on_click(() => this.showTerminal(Boolean(this.myPane()?.zoomed)))
        .child(this.myPane()?.zoomed ? "Terminal" : "Reader only"));

    const term = terminals().find((x) => x.address === this.terminal);
    const report = typeof term?.report === "string" ? term.report : term?.report?.msg ?? term?.report?.message ?? null;
    const activity = status === "working" ? h_flex().id("activity").flex_none().gap(8).items_center().px(14).py(6).border_t(1).border_color(t.border).bg(t.chrome)
      .child(svg(ICON("spinner")).size(11).flex_none().text_color(t.working).when(!shared("ui.calm"), (el) => el.spin(900)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(report || "Claude is working..."))
      .child(div().id("stop").flex_none().px(8).py(2).rounded(5).text_size(11.5).cursor_pointer().border_1().border_color(t.blocked).text_color(t.blocked)
        .hover((s) => s.bg(t.hover)).tooltip("Stop this turn (Esc in the terminal)").on_click((_e, cx) => this.interrupt(cx)).child("Stop")) : null;
    const leftover = this.leftover ? v_flex().id("leftover").flex_none().gap(6).px(14).py(8).border_t(1).border_color(t.border).bg(t.surface)
      .child(div().text_size(12.5).text_color(t.foreground)
        .child(`The box still had "${this.leftover.old}" from your last message. Send "${this.leftover.rest}" instead?`))
      .child(h_flex().gap(6)
        .child(div().id("lo-rest").px(10).py(3).rounded(6).text_size(12).cursor_pointer().bg(t.accent).text_color(t.accent_foreground)
          .on_click((_e, cx) => { this.input.set_value(this.leftover.rest); this.leftover = null; this.sendInput(cx, true); })
          .child(`Send "${this.leftover.rest.slice(0, 40)}"`))
        .child(div().id("lo-all").px(10).py(3).rounded(6).text_size(12).cursor_pointer().bg(t.raised).border_1().border_color(t.input)
          .on_click((_e, cx) => { this.leftover = null; this.sendInput(cx, true); })
          .child("Send all of it"))
        .child(div().id("lo-edit").px(10).py(3).rounded(6).text_size(12).cursor_pointer().text_color(t.muted)
          .on_click((_e, cx) => { this.leftover = null; this.input.focus(); this.refresh(cx); })
          .child("Edit"))) : null;
    const bash = (this.drawnBash = this.bashMode());
    const menu = this.commandMenu(t, cx);
    const composer = h_flex().id("composer").on_mouse_down("left", () => { this.selected = false; }).flex_none().gap(8).items_end().px(10).py(8).border_t(1).border_color(t.border).bg(t.surface)
      .child(v_flex().flex_1().min_w(0).rounded(7).border_1().border_color(bash ? BASH_PINK : t.input).bg(t.background).p(4)
        .child(Textarea.new(this.input).w_full().text_size(12.5))
        .when(bash, (el) => el.child(div().px(4).text_size(11).text_color(BASH_PINK).child("! bash mode: this runs as a shell command"))))
      .child(div().id("send").flex_none().px(12).py(5).rounded(7).text_size(12.5).font_weight(600).cursor_pointer()
        .bg(bash ? BASH_PINK : t.accent).text_color(t.accent_foreground).hover((s) => s.opacity(0.85)).on_click((_e, cx) => this.sendInput(cx)).child(bash ? "Run" : "Send"));

    return v_flex().id("reader").track_focus(this.handle).on_key_down((e, cx) => { if (this.menuKey(e.keystroke, cx)) { cx.stop_propagation(); return; } this.ctrlC(e, cx); this.ctrlV(e, cx); }).size_full().min_h(0).overflow_hidden().bg(t.background).text_size(12.5).text_color(t.foreground)
      // A new size rewraps the messages: while following, stay on the newest one.
      .on_size_change((size, cx) => {
        const moved = Math.abs(size.width - this.width) > 2 || Math.abs(size.height - this.height) > 2;
        this.height = size.height;
        if (!moved) return;
        this.width = size.width;
        if (this.sticks()) this.toBottom = true;
        this.refresh(cx);
      })
      .child(header)
      .child(h_flex().flex_1().min_h(0).overflow_hidden()
        .child(v_flex().flex_1().h_full().min_w(0).min_h(0).overflow_hidden().child(div().id("stream-wrap").flex_1().min_h(0).on_mouse_down("left", (e) => { this.pressAt = e.position; this.selected = false; }).on_mouse_up("left", (e) => this.noteSelection(e)).child(this.streamView))
          .when(Boolean(activity), (el) => el.child(activity)).when(Boolean(dock), (el) => el.child(dock)).when(Boolean(leftover), (el) => el.child(leftover)).when(Boolean(menu), (el) => el.child(menu)).child(composer))
        .when(wide, (el) => el.child(this.side(t))));
  }
}
