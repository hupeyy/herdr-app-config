// Runs parse.mjs on a fake transcript in a temp HOME: the start/offset the Reader uses to spot
// lines another run already read, and a broken state file starting over as a reset.
// node mods/reader/test/offset.mjs
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const here = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "reader-offset-"));
const app = join(root, "app"), home = join(root, "home");
mkdirSync(join(app, "mods", "reader"), { recursive: true });
for (const f of ["parse.mjs", "pics.js"]) copyFileSync(`${here}../${f}`, join(app, "mods", "reader", f));
const session = "11111111-2222-3333-4444-555555555555";
const transcript = join(home, ".claude", "projects", "-tmp-x", `${session}.jsonl`);
mkdirSync(join(transcript, ".."), { recursive: true });
const state = join(app, "data", "reader", `${session}.json`);

const say = (text, t) => appendFileSync(transcript, `${JSON.stringify({ type: "assistant", timestamp: t, message: { role: "assistant", content: [{ type: "text", text }] } })}\n`);
const parse = (...flags) => JSON.parse(execFileSync("node", [join(app, "mods", "reader", "parse.mjs"), session, ...flags], { env: { ...process.env, HOME: home } }).toString());
const texts = (d) => d.items.filter((x) => x.k === "asst").map((x) => x.text);

try {
  writeFileSync(transcript, "");
  say("one", "2026-12-08T10:00:00Z");
  const a = parse("--full");
  assert.equal(a.start, 0);
  assert.deepEqual(texts(a), ["one"]);

  // A Reader's next run starts where its last one stopped: nothing in between.
  say("two", "2026-12-08T10:01:00Z");
  const b = parse();
  assert.equal(b.start, a.offset);
  assert.deepEqual(texts(b), ["two"]);

  // Another run reads "three" first: this Reader's run starts past where it stopped (b.offset),
  // which is its sign to read the whole tail again.
  say("three", "2026-12-08T10:02:00Z");
  parse();
  say("four", "2026-12-08T10:03:00Z");
  const c = parse();
  assert.notEqual(c.start, b.offset);
  assert.deepEqual(texts(c), ["four"]);
  assert.deepEqual(texts(parse("--full")), ["one", "two", "three", "four"]);

  // A state file that will not parse starts over as a reset (the whole tail, replaced), not as
  // the whole transcript passed off as new lines.
  writeFileSync(state, "{\"version\":");
  const d = parse();
  assert.equal(d.reset, true);
  assert.equal(d.replaced, true);
  assert.deepEqual(texts(d), ["one", "two", "three", "four"]);
  console.log("offset: all passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
