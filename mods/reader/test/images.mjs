// Runs parse.mjs on a made-up transcript with every image form Claude Code writes, in a temp copy
// of the app folder, so the real data/reader state is never touched.
// node mods/reader/test/images.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const here = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "reader-img-"));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const JPG = Buffer.from("not really a jpeg").toString("base64");
const img = (data, media_type = "image/png") => ({ type: "image", source: { type: "base64", media_type, data } });
try {
  mkdirSync(join(root, "mods", "reader"), { recursive: true });
  for (const f of ["parse.mjs", "pics.js"]) copyFileSync(join(here, "..", f), join(root, "mods", "reader", f));
  const proj = join(root, "home", ".claude", "projects", "p");
  mkdirSync(proj, { recursive: true });
  const lines = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__linear-server__extract_images", input: { markdown: "![](x)" } }] } },
    { type: "call-started", toolUseId: "t1", name: "mcp__linear-server__extract_images", input: {} },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [img(PNG)] }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/a/b.png" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "ok" }] }, img(PNG)] } },
    { type: "user", imagePasteIds: [1], message: { content: [{ type: "text", text: "look at [Image #1]" }, img(JPG, "image/jpeg")] } },
    { type: "user", isMeta: true, message: { content: [{ type: "text", text: "[Image: source: /tmp/source.png]" }] } },
    { type: "user", message: { content: [img(PNG)] } },
    { type: "call-started", toolUseId: "t9", name: "Bash", input: { command: "echo a\necho b", description: "Two lines" } },
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: [{ type: "text", text: "[Image #1]" }, img(PNG)], inlinedImagePaths: ["/x/pasted.png"] } },
  ];
  writeFileSync(join(proj, "s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const run = () => JSON.parse(execFileSync("node", [join(root, "mods", "reader", "parse.mjs"), "s1", "--full"], { env: { ...process.env, HOME: join(root, "home") } }).toString());
  const out = run();
  const raw = JSON.stringify(out);
  assert.equal(raw.includes(PNG), false, "no base64 in the answer");
  assert.equal(readFileSync(join(root, "data", "reader", "s1.json"), "utf8").includes(PNG), false, "no base64 in the state file");

  const files = readdirSync(join(root, "data", "reader", "img")).sort();
  assert.equal(files.length, 2, "one file per distinct image");
  const png = `data/reader/img/${files.find((f) => f.endsWith(".png"))}`;
  const jpg = `data/reader/img/${files.find((f) => f.endsWith(".jpg"))}`;
  assert.deepEqual(readFileSync(join(root, png)), Buffer.from(PNG, "base64"));

  const results = out.items.filter((x) => x.k === "result");
  const p1 = { p: png, w: 1, h: 1 }; // the 1x1 PNG, sized from its header
  assert.deepEqual(results.map((r) => [r.id, r.image, r.pics]), [["t1", true, [p1]], ["t2", true, [p1]]]);
  const users = out.items.filter((x) => x.k === "user");
  assert.deepEqual(users.map((u) => [u.text, u.pics]), [["look at [Image #1]", [{ p: jpg }]], ["[image]", [p1]], ["[Image #1]", [{ p: "/x/pasted.png" }]]]);

  const mcp = out.items.find((x) => x.k === "tool" && x.id === "t1");
  assert.equal(mcp.input, true);
  assert.deepEqual(JSON.parse(mcp.detail), { markdown: "![](x)" });

  // t1 got its result after it started; t9 still waits on its permission prompt.
  assert.deepEqual(out.waiting.calls.map((c) => [c.id, c.name, c.detail]), [["t9", "Bash", "echo a\necho b"]]);

  rmSync(join(root, "data", "reader", "s1.json"));
  run(); // a second parse finds the files there and writes nothing new
  assert.equal(readdirSync(join(root, "data", "reader", "img")).length, 2);
  assert.equal(existsSync(join(root, png)), true);
  console.log("images: ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
