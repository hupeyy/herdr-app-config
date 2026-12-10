// Cuts a video into JPEG frames that the viewer draws one after another (herdr draws no video).
// Prints {dir, count, fps, w, h, seconds, truncated} as JSON. A second call for the same file
// (same path, size and mtime) answers from the cache.
// Usage: node frames.mjs <video> <out-root>

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// herdr cannot drop an image it drew, so every frame may stay decoded (4 bytes a pixel) while the
// app runs. Frame rate and width are fitted so one video stays under this budget.
const DECODED_BUDGET = 300 * 1024 * 1024;
const MAX_FPS = 10, MIN_FPS = 5;
const MAX_WIDTH = 800, GOOD_WIDTH = 560, MIN_WIDTH = 320;
const MAX_SECONDS = 90;

const [src, outRoot] = process.argv.slice(2);
if (!src || !outRoot) { console.error("usage: frames.mjs <video> <out-root>"); process.exit(2); }

const st = statSync(src);
const name = createHash("sha1").update(`${src}:${st.size}:${st.mtimeMs}`).digest("hex").slice(0, 20);
const dir = join(outRoot, name);
const doneFile = join(dir, "done.json");
if (existsSync(doneFile)) { process.stdout.write(readFileSync(doneFile, "utf8")); process.exit(0); }

const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ?? "ffmpeg";
const ffprobe = ffmpeg.replace(/ffmpeg$/, "ffprobe");
const probe = (entries, stream = []) => execFileSync(ffprobe, ["-v", "error", ...stream, "-show_entries", entries, "-of", "csv=p=0", src], { encoding: "utf8" }).trim();
const seconds = Number(probe("format=duration")) || null;
const [srcW, srcH] = probe("stream=width,height", ["-select_streams", "v:0"]).split(",").map(Number);
const aspect = srcW && srcH ? srcW / srcH : 16 / 9;

function fit() {
  const playSeconds = Math.min(seconds ?? MAX_SECONDS, MAX_SECONDS);
  const widthAt = (fps) => Math.floor(Math.sqrt((DECODED_BUDGET / 4 / (playSeconds * fps)) * aspect));
  let fps = MAX_FPS;
  while (fps > MIN_FPS && widthAt(fps) < GOOD_WIDTH) fps--;
  return { fps, width: Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, srcW || MAX_WIDTH, widthAt(fps))) };
}
const { fps, width } = fit();

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
execFileSync(ffmpeg, ["-v", "error", "-y", "-i", src, "-t", String(MAX_SECONDS), "-an",
  "-vf", `fps=${fps},scale=${width - (width % 2)}:-2`, "-q:v", "4", join(dir, "%05d.jpg")], { stdio: ["ignore", "ignore", "pipe"], timeout: 120000 });

const frames = readdirSync(dir).filter((f) => f.endsWith(".jpg"));
if (!frames.length) { console.error("ffmpeg wrote no frames"); process.exit(1); }
const first = readFileSync(join(dir, frames[0]));
let w = null, h = null;
for (let i = 2; i + 9 < first.length;) {
  if (first[i] !== 0xff) { i++; continue; }
  const marker = first[i + 1];
  if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) { h = first.readUInt16BE(i + 5); w = first.readUInt16BE(i + 7); break; }
  i += 2 + first.readUInt16BE(i + 2);
}
const info = JSON.stringify({ dir: name, count: frames.length, fps, w, h, seconds, truncated: Boolean(seconds && seconds > MAX_SECONDS) });
writeFileSync(doneFile, info);
process.stdout.write(info);
