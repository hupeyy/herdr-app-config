// One Update sprites run's log: compares SpriteCollab's tracker.json with the last run's copy, fetches
// the Normal portraits that changed, and adds the run to data/sprite-log.json (newest first).
//   node sprite-update.mjs <refresh>   refresh: the click's time; a run already logged is left alone
// A changed portrait gets a new file name (revised.json maps dex to it): herdr keeps a decoded image by path.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { changes, flatten } from "./sprite-log.mjs";

const RAW = "https://raw.githubusercontent.com/PMDCollab/SpriteCollab/master";
const DATA = join(process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app"), "data");
const PORTRAITS = join(DATA, "pokemon-portraits");
const LOG = join(DATA, "sprite-log.json");
const SNAPSHOT = join(DATA, "sprite-tracker.json");
const REVISED = join(PORTRAITS, "revised.json");
const KEEP_RUNS = 20;
const TRIES = 4;

const refresh = Number(process.argv[2]);
if (!refresh) throw new Error("usage: node sprite-update.mjs <refresh>");
const read = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
const write = (file, value) => { writeFileSync(`${file}.tmp`, JSON.stringify(value)); renameSync(`${file}.tmp`, file); };
const logged = () => read(LOG, []).some((r) => r.refresh === refresh);

async function get(url) {
  let error;
  for (let i = 0; i < TRIES; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      error = new Error(`${url}: ${res.status}`);
      if (res.status === 404) break;
    } catch (e) { error = e; }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw error;
}

if (!logged()) {
  mkdirSync(PORTRAITS, { recursive: true });
  const after = flatten(JSON.parse(await get(`${RAW}/tracker.json`)));
  const last = read(SNAPSHOT, null);
  const found = last ? changes(last.entries, after) : [];

  const revised = read(REVISED, {});
  const retry = [];
  const old = [];
  // Only a species' own portrait is in the picker, so forms are logged but not fetched.
  const wanted = new Set([...(last?.retry ?? []), ...found.filter((c) => c.kind === "portrait" && !c.path.includes("/")).map((c) => c.dex)]);
  for (const dex of wanted) {
    const current = join(PORTRAITS, revised[dex] ?? `${dex}.png`);
    if (!existsSync(current)) continue; // the picker's first download (portraits.mjs) brings it
    try {
      const png = await get(`${RAW}/portrait/${String(dex).padStart(4, "0")}/Normal.png`);
      if (png.equals(readFileSync(current))) continue;
      const name = `${dex}-${refresh.toString(36)}.png`;
      writeFileSync(join(PORTRAITS, name), png);
      if (revised[dex] && revised[dex] !== name) old.push(revised[dex]);
      revised[dex] = name;
    } catch { retry.push(dex); }
  }
  write(REVISED, revised);
  for (const name of old) rmSync(join(PORTRAITS, name), { force: true });

  if (!logged()) {
    // The log goes first: a crash before the snapshot repeats entries, the other order would lose them.
    write(LOG, [{ refresh, since: last?.refresh ?? null, changes: found, portraitsFailed: retry.length }, ...read(LOG, [])].slice(0, KEEP_RUNS));
    write(SNAPSHOT, { refresh, retry, entries: after });
  }
}
