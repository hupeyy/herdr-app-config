// Downloads one image or video for the detail views and prints {file, w, h} as JSON. A video also
// gets a poster (its first frame as JPEG): {file, w, h, video: true, poster}.
// Usage: node fetch-image.mjs <jira|github|linear> <cache-key> <url> <out-dir>
// The token is read here, not passed on the command line, and is sent only to its own service's
// host: a PR body can link an image on any server, and that server must not see the token.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const [kind, key, url, outDir] = process.argv.slice(2);
if (!kind || !key || !url || !outDir) { console.error("usage: fetch-image.mjs <jira|github|linear> <key> <url> <out-dir>"); process.exit(2); }

const name = createHash("sha1").update(`${kind}:${key}`).digest("hex").slice(0, 20);

function jiraAuth() {
  const text = readFileSync(join(homedir(), ".config/jiratui/config.yaml"), "utf8");
  const c = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) c[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^["']|["']$/g, "");
  }
  return { origin: new URL(c.jira_api_base_url).origin, header: `Basic ${Buffer.from(`${c.jira_api_username}:${c.jira_api_token}`).toString("base64")}` };
}

// A repo file shown as an image (blob/<ref>/<path>?raw=true, or raw.githubusercontent.com) is
// private in a private repo: read it through the contents API, which takes the token.
function githubRequest(target) {
  const u = new URL(target);
  let m = u.hostname === "github.com" && /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/.exec(u.pathname);
  if (!m && u.hostname === "raw.githubusercontent.com") m = /^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(u.pathname);
  const token = () => execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  if (m) {
    const [, owner, repo, ref, path] = m;
    return {
      url: `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(decodeURIComponent(ref))}`,
      headers: { Authorization: `bearer ${token()}`, Accept: "application/vnd.github.raw", "User-Agent": "herdr-tasks" },
    };
  }
  if (u.hostname === "api.github.com") return { url: target, headers: { Authorization: `bearer ${token()}`, "User-Agent": "herdr-tasks" } };
  return { url: target, headers: { "User-Agent": "herdr-tasks" } };
}

// Linear's uploads need the API key, from the same places linear-data.js reads it.
const LINEAR_HOSTS = new Set(["uploads.linear.app", "api.linear.app"]);
function linearKey() {
  const fromFile = (() => {
    try {
      const line = readFileSync(join(homedir(), ".config/linear/config.yaml"), "utf8").split(/\r?\n/).find((l) => /^\s*(linear_)?api_key\s*:/.test(l));
      return line?.slice(line.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "");
    } catch { return ""; }
  })();
  if (process.env.LINEAR_API_KEY) return process.env.LINEAR_API_KEY;
  if (fromFile) return fromFile;
  for (const service of ["linear", "linear-api-key"]) {
    try { const k = execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); if (k) return k; } catch { /* next */ }
  }
  try {
    const out = execFileSync("/bin/zsh", ["-ic", "printf '\\n@@LINEAR@@%s' \"$LINEAR_API_KEY\""], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] });
    return out.includes("@@LINEAR@@") ? out.split("@@LINEAR@@").pop().trim() : "";
  } catch { return ""; }
}

function request() {
  if (kind === "linear") {
    // The key goes to Linear's own hosts only; fetch drops it on a redirect to another origin.
    if (new URL(url).protocol !== "https:" || !LINEAR_HOSTS.has(new URL(url).hostname)) return { url, headers: {} };
    const k = linearKey();
    return { url, headers: k ? { Authorization: k } : {} };
  }
  if (kind === "jira") {
    const auth = jiraAuth();
    // Jira answers with a redirect to its media host; fetch drops Authorization on that cross-origin hop.
    return new URL(url).origin === auth.origin ? { url, headers: { Authorization: auth.header } } : { url, headers: {} };
  }
  return githubRequest(url);
}

// MP4 and QuickTime carry "ftyp" at byte 4; WebM starts with the EBML magic.
function videoType(b) {
  if (b.length > 12 && b.toString("ascii", 4, 8) === "ftyp") return b.toString("ascii", 8, 10) === "qt" ? "mov" : "mp4";
  if (b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  return null;
}

const ffmpegBin = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ?? "ffmpeg";
function poster(video, out) {
  execFileSync(ffmpegBin, ["-v", "error", "-y", "-i", video, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", out], { stdio: ["ignore", "ignore", "pipe"], timeout: 60000 });
  const b = readFileSync(out);
  return sizeOf(b);
}

// Pixel size from the file header: PNG, GIF, JPEG and WebP. SVG has none (null).
function sizeOf(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { ext: "png", w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString("ascii", 0, 3) === "GIF") return { ext: "gif", w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { ext: "webp", w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (chunk === "VP8L") { const n = b.readUInt32LE(21); return { ext: "webp", w: 1 + (n & 0x3fff), h: 1 + ((n >> 14) & 0x3fff) }; }
    return { ext: "webp", w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { ext: "jpg", w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
    return { ext: "jpg", w: null, h: null };
  }
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(b.toString("utf8", 0, 400))) return { ext: "svg", w: null, h: null };
  return null;
}

mkdirSync(outDir, { recursive: true });
const done = readdirSync(outDir).find((f) => f.startsWith(`${name}.`) && !f.endsWith(".json"));
if (done && existsSync(join(outDir, `${name}.json`))) {
  process.stdout.write(readFileSync(join(outDir, `${name}.json`), "utf8"));
  process.exit(0);
}

const req = request();
const response = await fetch(req.url, { headers: req.headers, redirect: "follow", signal: AbortSignal.timeout(150000) });
if (!response.ok) { console.error(`HTTP ${response.status}`); process.exit(1); }
const bytes = Buffer.from(await response.arrayBuffer());
const video = videoType(bytes);
if (bytes.length > (video ? MAX_VIDEO_BYTES : MAX_BYTES)) { console.error(`too large: ${bytes.length} bytes`); process.exit(1); }
if (video) {
  const file = `${name}.${video}`;
  writeFileSync(join(outDir, file), bytes);
  const size = poster(join(outDir, file), join(outDir, `${name}.poster.jpg`));
  const info = JSON.stringify({ file, w: size?.w ?? null, h: size?.h ?? null, video: true, poster: `${name}.poster.jpg` });
  writeFileSync(join(outDir, `${name}.json`), info);
  process.stdout.write(info);
  process.exit(0);
}
const size = sizeOf(bytes);
if (!size) { console.error(`not an image (${response.headers.get("content-type") ?? "no type"})`); process.exit(1); }

const file = `${name}.${size.ext}`;
writeFileSync(join(outDir, file), bytes);
const info = JSON.stringify({ file, w: size.w, h: size.h });
writeFileSync(join(outDir, `${name}.json`), info);
process.stdout.write(info);
