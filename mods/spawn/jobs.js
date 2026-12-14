// What Spawn can start, and how a filled-in form becomes a space with an agent.
// Pure (no herdr imports), so `node test/jobs.mjs` checks it without the app.

export const MODELS = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];
export const MODES = ["auto", "manual", "plan"];

// A job's flags: "toggle" (on/off), "pick" (any of options, joined by commas) or "text" (a value).
// `target` is the skill's first argument; `required` means Spawn refuses without it.
export const JOBS = [
  {
    id: "pr-review",
    label: "Review a PR",
    skill: "pr-review",
    target: { label: "PR (empty: sweep by --repo, --all or --requested)", placeholder: "RP_25#1459 or a PR link", required: false },
    flags: [
      { id: "repo", kind: "pick", options: ["rp25", "m3", "portal"], help: "Repos to sweep when no PR is given" },
      { id: "all", kind: "toggle", help: "Every repo's open PRs except mine, plus bot and outside PRs" },
      { id: "requested", kind: "toggle", help: "PRs awaiting my review, plus bot and outside PRs" },
      { id: "no-handoff", kind: "toggle", help: "Skip the hand-off after posting" },
    ],
    defaults: { model: "opus", mode: "auto" },
  },
  {
    id: "pr-resolve",
    label: "Resolve threads",
    skill: "pr-resolve",
    target: { label: "PR (empty: sweep by --repo or --all)", placeholder: "RP_25#1459 or a PR link", required: false },
    flags: [
      { id: "repo", kind: "pick", options: ["rp25", "m3", "portal"], help: "Repos to sweep when no PR is given" },
      { id: "all", kind: "toggle", help: "All my open PRs with open threads, plus red or conflicting bot PRs" },
      { id: "merge", kind: "toggle", help: "Merge approved PRs with nothing left" },
      { id: "no-handoff", kind: "toggle", help: "Stop after the fixes; do not request reviewers" },
    ],
    defaults: { model: "opus", mode: "auto" },
  },
  {
    id: "herdr-config",
    label: "Make a herdr mod",
    skill: "herdr-config",
    target: { label: "What to make or change", placeholder: "A sidebar button that…", required: true, multiline: true },
    flags: [
      { id: "new", kind: "text", placeholder: "new mod name", help: "Make a new mod with this folder name" },
      { id: "mod", kind: "text", placeholder: "existing mod", help: "Change this existing mod" },
      { id: "no-reload", kind: "toggle", help: "Do not try the change in the running app" },
    ],
    defaults: { model: "sonnet", mode: "auto" },
  },
];

export const jobOf = (id) => JOBS.find((j) => j.id === id) ?? JOBS[0];

const MOD_NAME = /^[a-z0-9][a-z0-9-]*$/;
// "RP_25#1459", "ripplepoint/RP_25#1459" or a github.com PR link.
const PR = /^(?:[\w.-]+\/)?[\w.-]+#\d+$|^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/;

// The problem with the form, or null when it can spawn.
export function problem(job, form) {
  const target = (form.target ?? "").trim();
  const flags = form.flags ?? {};
  if (job.target.required && !target) return `${job.target.label} is needed`;
  if ((job.id === "pr-review" || job.id === "pr-resolve") && target && !PR.test(target)) return "PR: use RP_25#1459 or a PR link";
  if (job.id === "pr-review" && !target && !flags.all && !flags.requested && !(flags.repo ?? []).length) return "Give a PR, or pick --repo, --all or --requested";
  if (job.id === "pr-resolve" && !target && !flags.all && !(flags.repo ?? []).length) return "Give a PR, or pick --repo or --all";
  if (job.id === "herdr-config") {
    if (flags.new && flags.mod) return "Pick --new or --mod, not both";
    for (const id of ["new", "mod"]) if (flags[id] && !MOD_NAME.test(flags[id])) return `--${id}: lowercase letters, digits and dashes`;
  }
  if (!MODELS.some((m) => m.id === form.model)) return "Pick a model";
  if (!MODES.includes(form.mode)) return "Pick a permission mode";
  return null;
}

// The flags as the skill reads them, in the job's order.
function flagWords(job, flags) {
  const words = [];
  for (const f of job.flags) {
    const v = flags[f.id];
    if (f.kind === "toggle" && v) words.push(`--${f.id}`);
    if (f.kind === "pick" && v?.length) words.push(`--${f.id}=${f.options.filter((o) => v.includes(o)).join(",")}`);
    if (f.kind === "text" && v?.trim()) words.push(`--${f.id} ${v.trim()}`);
  }
  return words;
}

const prShort = (target) => {
  const link = target.match(/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)/);
  return link ? `${link[1]}#${link[2]}` : target.replace(/^[\w.-]+\//, "");
};

const sweepName = (flags) => (flags.all ? "all" : flags.requested ? "requested" : flags.repo.join(","));

function spaceName(job, target, flags) {
  if (job.id === "pr-review") return `review ${target ? prShort(target) : sweepName(flags)}`;
  if (job.id === "pr-resolve") return `resolve ${target ? prShort(target) : sweepName(flags)}`;
  return `mod ${flags.new?.trim() || flags.mod?.trim() || "config"}`;
}

// The space to make: its name, folder, the agent's argv and its first message.
// The PR skills start in the dev root and make their own worktrees; herdr-config works in the app folder.
export function spawnSpec(job, form, { devRoot, appHome }) {
  const target = (form.target ?? "").trim();
  const flags = form.flags ?? {};
  const words = flagWords(job, flags);
  // One line: a newline typed into the agent would send the message early.
  const text = target.replace(/\s+/g, " ");
  const task = job.target.multiline
    ? [`/${job.skill}`, ...words, text].join(" ")
    : [`/${job.skill}`, text, ...words].filter(Boolean).join(" ");
  return {
    name: spaceName(job, target, flags),
    folder: job.id === "herdr-config" ? appHome : devRoot,
    argv: ["claude", "--model", form.model, "--permission-mode", form.mode],
    task,
  };
}
