#!/usr/bin/env node
// The slash commands a Claude Code session offers, for the Reader's "/" menu.
//   node commands.mjs [cwd]  ->  [{ name: "/flow", desc, src: "built-in" | "skill" | "command" | "project" }]
// Sources: Claude Code's built-ins, ~/.claude/skills/*/SKILL.md, ~/.claude/commands/*.md, and the
// same two folders under <cwd>/.claude. A project entry wins over a personal one of the same name.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BUILT_IN = {
  clear: "Start a new conversation with an empty context",
  compact: "Summarize the conversation to free context (optional: what to keep)",
  context: "Show what fills the context window",
  cost: "Show the tokens and cost of this session",
  model: "Choose the model",
  resume: "Resume an earlier conversation",
  rewind: "Go back to an earlier point in the conversation or the code",
  help: "List commands and help",
  login: "Sign in or switch account",
  logout: "Sign out",
  status: "Show version, model, account and connection",
  usage: "Show plan usage limits",
  config: "Open settings",
  permissions: "Manage tool permission rules",
  memory: "Edit the CLAUDE.md memory files",
  init: "Create a CLAUDE.md for this project",
  agents: "Manage subagents",
  mcp: "Manage MCP servers",
  hooks: "Manage hooks",
  plugin: "Manage plugins",
  skills: "List the available skills",
  review: "Review a pull request (built-in)",
  "security-review": "Security review of the pending changes (built-in)",
  "add-dir": "Add a working directory",
  doctor: "Check the installation",
  export: "Export the conversation to a file or the clipboard",
  fast: "Toggle fast mode",
  ide: "Manage IDE integrations",
  "pr-comments": "Get the comments of a pull request",
  "release-notes": "Show the release notes",
  statusline: "Set up the status line",
  tasks: "List and manage background tasks",
  bashes: "List and manage background shells",
  todos: "Show the current todo list",
  vim: "Toggle vim editing mode",
  "output-style": "Set the output style",
  "terminal-setup": "Install the Shift+Enter key binding",
  bug: "Send feedback about Claude Code",
  exit: "Quit Claude Code",
};

// name and description from a file's YAML front matter (plain, quoted, or a folded ">" block).
function frontMatter(file) {
  let text;
  try { text = readFileSync(file, "utf8").slice(0, 8000); } catch { return {}; }
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { body: text };
  const lines = m[1].split(/\r?\n/);
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^(name|description):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (!value || /^[>|][+-]?$/.test(value)) {
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(" ");
    }
    out[kv[1]] = value.replace(/^(["'])([\s\S]*)\1$/, "$2");
  }
  out.body = text.slice(m[0].length);
  return out;
}

const brief = (s) => { const x = (s ?? "").replace(/\s+/g, " ").trim(); return x.length > 160 ? `${x.slice(0, 159)}…` : x; };
const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };

const found = new Map();
const add = (name, desc, src) => { if (/^[\w:.-]+$/.test(name)) found.set(name, { name: `/${name}`, desc: brief(desc), src }); };
for (const [name, desc] of Object.entries(BUILT_IN)) add(name, desc, "built-in");

function scan(root, project) {
  for (const entry of list(join(root, "skills"))) {
    const file = join(root, "skills", entry, "SKILL.md"); // statSync and readFileSync follow symlinks
    if (!existsSync(file)) continue;
    const fm = frontMatter(file);
    add(fm.name || entry, fm.description, project ? "project" : "skill");
  }
  const walk = (dir, prefix) => {
    for (const entry of list(dir)) {
      const path = join(dir, entry);
      let isDir = false;
      try { isDir = statSync(path).isDirectory(); } catch { continue; }
      if (isDir) { walk(path, `${prefix}${entry}:`); continue; }
      if (!entry.endsWith(".md")) continue;
      const fm = frontMatter(path);
      add(`${prefix}${entry.slice(0, -3)}`, fm.description || (fm.body ?? "").split(/\r?\n/).find((l) => l.trim()) || "", project ? "project" : "command");
    }
  };
  walk(join(root, "commands"), "");
}
scan(join(homedir(), ".claude"), false);
const cwd = process.argv[2];
if (cwd && existsSync(join(cwd, ".claude")) && join(cwd, ".claude") !== join(homedir(), ".claude")) scan(join(cwd, ".claude"), true);

const rank = { project: 0, skill: 1, command: 1, "built-in": 2 };
console.log(JSON.stringify([...found.values()].sort((a, b) => rank[a.src] - rank[b.src] || a.name.localeCompare(b.name))));
