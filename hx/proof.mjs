// hx proof: QA proofs (screenshots, GIFs, videos) that a ticket agent posts for Alex to review in
// the Proofs page (Developer tools). Alex approves or rejects each one, and the answer goes back to
// the agent the way hx decide answers do. A proof goes to Linear or a PR body only once approved.
// The files are copied under the app's data folder (the page draws only files there); nothing is
// uploaded anywhere.

import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fold, isPending, nextId, ordered, undelivered } from "../mods/developer-tools/proof-store.js";
import { oneLine } from "./decide.mjs";
import { answerCommand, askerOf, deliveryText as sentText, need, parse, print, reviewStore } from "./review-queue.mjs";

const APP_HOME = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let storeOverride = null, filesOverride = null;
const storePath = () => storeOverride || process.env.HX_PROOFS || join(homedir(), ".claude", "proofs", "proofs.jsonl");
// Relative to the app home, so the page's image() can draw it.
const filesRel = () => filesOverride || process.env.HX_PROOF_FILES || "data/proofs";

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const VIDEO = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const MAX_BYTES = 200 * 1024 * 1024;

export const PROOF_USAGE = `Proofs for Alex (screenshots, GIFs, videos; reviewed in Developer tools > Proofs)
  hx proof add --ticket <KEY> --file <path> [--file <path> ...] --note "<what it shows>"
               [--pr <url|repo#n>] [--branch <name>] [--replaces <P-n>] [--asker <target>]
                                       local files only, synthetic data only (no customer data).
                                       Copies them for the page and prints the id (P-n). Do not put
                                       the proof in Linear or a PR body until Alex approves it: the
                                       answer comes to your pane as "Proof P-n ... approved|rejected"
  hx proof list [--pending] [--ticket <KEY>] [--json]
  hx proof show <P-n> [--json]         status, note, files and Alex's answer
  hx proof approve <P-n> [note...] | reject <P-n> <note...> | undo <P-n>
                                       the Proofs page only (refused from an agent pane: a relay
                                       cannot approve). undo: an approval or rejection made by
                                       mistake; the proof waits again and the agent is told
  hx proof deliver <P-n>               send the answer again after a failed delivery
  hx proof withdraw <P-n> --reason "<why>"
  The store is ~/.claude/proofs/proofs.jsonl (append-only); --store <file> or HX_PROOFS uses another.`;

const store = reviewStore({ path: storePath, fold, prefix: "P", noun: "proof", list: "hx proof list" });
const read = store.read, append = store.append, get = store.get;
const deliveryText = (d) => sentText(d, "hx proof deliver <id>");

// ---- files ----

function pixelSize(file) {
  try {
    const out = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const w = Number(out.match(/pixelWidth:\s*(\d+)/)?.[1]), h = Number(out.match(/pixelHeight:\s*(\d+)/)?.[1]);
    return w && h ? { w, h } : { w: null, h: null };
  } catch { return { w: null, h: null }; }
}

// A video has no picture the page can draw, so ffmpeg takes one frame as its poster.
function poster(video, out) {
  for (const at of ["1", "0"]) {
    try {
      execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", at, "-i", video, "-frames:v", "1", out], { stdio: "ignore", timeout: 30000 });
      if (existsSync(out)) return true;
    } catch {}
  }
  return false;
}

function checkFile(path) {
  if (/^[a-z]+:\/\//i.test(path)) throw new Error(`${path}: a proof is a local file, not a URL`);
  const abs = resolve(path);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`${path}: no such file`);
  const ext = extname(abs).toLowerCase();
  if (!IMAGE.has(ext) && !VIDEO.has(ext)) throw new Error(`${path}: not an image or video (${[...IMAGE, ...VIDEO].join(" ")})`);
  if (statSync(abs).size > MAX_BYTES) throw new Error(`${path}: larger than 200 MB`);
  return { abs, ext };
}

// Copies the files to <app>/data/proofs/<id>/ and describes each for the page.
function copyFiles(id, checked) {
  const relDir = `${filesRel()}/${id}`;
  mkdirSync(join(APP_HOME, relDir), { recursive: true });
  return checked.map(({ abs, ext }, i) => {
    const rel = `${relDir}/${i + 1}${ext}`;
    copyFileSync(abs, join(APP_HOME, rel));
    const kind = VIDEO.has(ext) ? "video" : ext === ".gif" ? "gif" : "image";
    const file = { name: basename(abs), source: abs, path: rel, kind };
    if (kind !== "video") return { ...file, ...pixelSize(abs) };
    const posterRel = `${relDir}/${i + 1}.poster.png`;
    if (!poster(abs, join(APP_HOME, posterRel))) return { ...file, poster: null, w: null, h: null };
    return { ...file, poster: posterRel, ...pixelSize(join(APP_HOME, posterRel)) };
  });
}

// ---- delivery ----

function message(r) {
  const head = `Proof ${r.id} (${r.ticket ?? "no ticket"}${r.pr ? `, ${r.pr}` : ""}): ${oneLine(r.note)}`;
  const note = r.verdict_note ? `: "${oneLine(r.verdict_note)}"` : "";
  if (r.status === "approved") return `${head} -> approved by ${r.answered_by}${note}. You may now put it in Linear and the PR body.`;
  return `${head} -> rejected by ${r.answered_by}${note}. Do not post it. Fix what the note says, then add a new proof with hx proof add ... --replaces ${r.id}.`;
}

// ---- output ----

const stateText = (r) => (r.status === "pending" ? "pending" : `${r.status}${r.verdict_note ? `: ${oneLine(r.verdict_note)}` : ""}${undelivered(r) ? " [NOT delivered]" : ""}`);

function listText(records) {
  if (!records.length) return "no proofs";
  return ordered(records).map((r) => `  ${r.id.padEnd(5)} ${(r.ticket ?? "-").padEnd(10)} ${stateText(r)}  |  ${oneLine(r.note)}  |  ${r.files.length} file(s), ${r.asker?.name ?? "?"}`).join("\n");
}

function showText(r) {
  return [
    `${r.id}  ${r.status}${r.ticket ? `  ${r.ticket}` : ""}`,
    `Note:     ${r.note}`,
    ...(r.pr ? [`PR:       ${r.pr}`] : []),
    ...(r.branch ? [`Branch:   ${r.branch}`] : []),
    ...(r.replaces ? [`Replaces: ${r.replaces}`] : []),
    ...r.files.map((f) => `File:     ${f.source} (${f.kind}${f.w ? `, ${f.w}x${f.h}` : ""})`),
    `Asker:    ${r.asker?.name ?? "?"}${r.asker?.terminal ? ` (${r.asker.terminal})` : ""}`,
    `Created:  ${r.created_at}`,
    ...(r.status !== "pending" ? [`Answer:   ${stateText(r)}  (${r.answered_by ?? "-"}, ${r.answered_at})`] : []),
    ...(r.delivery ? [`Delivery: ${deliveryText(r.delivery)}`] : []),
  ].join("\n");
}

export function proof(argv, hx) {
  const { pos, opt } = parse(argv, ["file"]);
  const [sub, ...rest] = pos;
  storeOverride = opt.store ?? null;
  filesOverride = opt["files-dir"] ?? null;

  if (sub === "add") {
    const checked = need(opt.file, "--file").map(checkFile);
    const fields = {
      ticket: oneLine(need(opt.ticket, "--ticket")).toUpperCase(),
      note: oneLine(need(opt.note, "--note")),
      pr: opt.pr ? oneLine(opt.pr) : null,
      branch: opt.branch ? oneLine(opt.branch) : null,
      replaces: opt.replaces ? get(read(), opt.replaces).id : null,
      asker: askerOf(hx, opt),
    };
    const e = append((records) => {
      const id = nextId(records);
      return { ev: "add", id, ...fields, files: copyFiles(id, checked) };
    });
    return print(opt, { id: e.id }, `${e.id}: waiting for Alex in Developer tools > Proofs. Do not post it until the answer comes.`);
  }

  if (sub === "list" || !sub) {
    const ticket = opt.ticket?.toUpperCase();
    const records = read().filter((r) => (!opt.pending || isPending(r)) && (!ticket || r.ticket === ticket));
    return print(opt, records, listText(records));
  }

  if (sub === "show") {
    const r = get(read(), need(rest[0], "an id"));
    return print(opt, r, showText(r));
  }

  if (answerCommand(hx, store, sub, rest, opt, { isPending, message, retry: "hx proof deliver <id>" })) return;

  throw new Error(`unknown: hx proof ${sub} (hx help)`);
}
