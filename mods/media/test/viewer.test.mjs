// node mods/media/test/viewer.test.mjs
import assert from "node:assert/strict";
import { latestOnly, openIndex, stepIndex } from "../viewer.js";

const items = (n) => Array.from({ length: n }, (_, i) => ({ kind: "video", path: `clip${i + 1}.mp4` }));
let failures = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

// A deterministic shuffle with repeats: every index at least twice, in a mixed order.
function randomOrder(n, seed = 7) {
  const order = [...Array(n).keys(), ...Array(n).keys(), 2 % n, 0, n - 1, n - 1];
  for (let i = order.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

const ORDERS = { sequential: [0, 1, 2, 3, 4], reverse: [4, 3, 2, 1, 0], random: randomOrder(5) };

await test("each click opens the item it names (sequential, reverse, random with repeats)", () => {
  for (const [name, order] of Object.entries(ORDERS)) {
    for (const i of order) {
      const p = { index: i, items: items(5) };
      assert.equal(p.items[openIndex(p)].path, `clip${i + 1}.mp4`, `${name}: clicked ${i}`);
    }
  }
});

await test("a missing or bad index opens the first item; an index past the end opens the last", () => {
  assert.equal(openIndex({ items: items(3) }), 0);
  assert.equal(openIndex({ index: "2", items: items(3) }), 0);
  assert.equal(openIndex({ index: -4, items: items(3) }), 0);
  assert.equal(openIndex({ index: 9, items: items(3) }), 2);
  assert.equal(openIndex(undefined), 0);
  assert.equal(openIndex({ index: 1, items: [] }), 0);
});

await test("arrows walk every item forward and back, wrapping", () => {
  const seen = [];
  let i = 0;
  for (let k = 0; k < 5; k++) { seen.push(i); i = stepIndex(i, 1, 5); }
  assert.deepEqual(seen, [0, 1, 2, 3, 4]);
  assert.equal(i, 0);
  assert.equal(stepIndex(0, -1, 5), 4);
  assert.equal(stepIndex(0, 1, 1), 0);
});

// A fake player: start takes a while and records which file it started.
function fakePlayer(log, ms = 5) {
  return latestOnly(async (path) => {
    log.push(`start ${path}`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`playing ${path}`);
    return path;
  });
}

await test("plays one after another each start the clicked file, in order", async () => {
  for (const [name, order] of Object.entries(ORDERS)) {
    const log = [];
    const play = fakePlayer(log);
    for (const i of order) assert.equal(await play(`clip${i + 1}.mp4`), `clip${i + 1}.mp4`, name);
    assert.deepEqual(log.filter((l) => l.startsWith("playing")), order.map((i) => `playing clip${i + 1}.mp4`), name);
  }
});

await test("quick clicks never leave an older file playing: the last click wins", async () => {
  const log = [];
  const play = fakePlayer(log);
  const clicks = randomOrder(5).map((i) => `clip${i + 1}.mp4`);
  const results = await Promise.all(clicks.map((c) => play(c)));
  const last = clicks.at(-1);
  assert.equal(log.at(-1), `playing ${last}`);
  assert.equal(results[0], last, "the running call reports the file that ends up playing");
  // The first click starts at once; the clicks made while it runs collapse into the last one.
  assert.deepEqual(log.filter((l) => l.startsWith("start")), [`start ${clicks[0]}`, `start ${last}`]);
});

await test("the first start begins in the same tick as the call (herdr drops chained microtasks)", () => {
  const log = [];
  const play = fakePlayer(log);
  play("clip1.mp4");
  assert.deepEqual(log, ["start clip1.mp4"]);
});

await test("a failed start does not block the next one", async () => {
  let n = 0;
  const play = latestOnly(async (path) => { if (n++ === 0) throw new Error("boom"); return path; });
  await assert.rejects(play("a"));
  assert.equal(await play("b"), "b");
});

await test("the viewer reads its index from props(), not from init's empty first argument", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../main.js", import.meta.url), "utf8");
  const init = /\binit\((\w+)[^)]*\)\s*\{([\s\S]*?)\n  \}/.exec(src);
  assert.ok(init, "init() not found");
  assert.match(init[2], /openIndex\(props\(\)\)/);
  assert.doesNotMatch(init[2], new RegExp(`\\b${init[1]}\\?*\\.`), "init reads its first argument");
});

if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log("all passed");
