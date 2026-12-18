// Runs readPrompt (cut out of main.js) on real screens saved with `hc read tN --lines 0`.
// node mods/reader/test/prompt.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const here = new URL(".", import.meta.url).pathname;
const src = readFileSync(`${here}../main.js`, "utf8");
const cut = src.slice(src.indexOf("const OPTION ="), src.indexOf("// The message list is the costly part"));
const { readPrompt } = new Function(`${cut}\nreturn { readPrompt };`)();
const read = (name) => { // as readScreen() does
  const all = readFileSync(`${here}screens/${name}.txt`, "utf8").split("\n").map((l) => l.replace(/\s+$/, ""));
  return readPrompt(all.filter((l) => l.trim()).slice(-60), all.slice(-80));
};
const rows = (p) => p.options.map((o) => `${o.current ? ">" : ""}${o.checked === undefined ? "" : o.checked ? "[x]" : "[ ]"}${o.label}`);

let p = read("multi-q1");
assert.equal(p.ask && p.multi, true);
assert.match(p.question, /^Which sidebar sections .* narrow pane\?$/);
assert.deepEqual(p.tabs, [{ label: "Sidebar", done: false }, { label: "Stacks", done: false }, { label: "Theme", done: false }]);
assert.deepEqual(rows(p), [">[ ]Outline", "[ ]Comments", "[ ]Session notes", "[ ]Files changed", "[ ]Type something", "Next", "Chat about this"]);
assert.match(p.options[0].more, /^Shows the heading tree/);

p = read("multi-q1-picked13");
assert.deepEqual(rows(p).slice(0, 3), ["[x]Outline", "[ ]Comments", ">[x]Session notes"]);
assert.equal(p.cursor, 2);

p = read("multi-q1-on-next"); // the cursor on the unnumbered row
assert.equal(p.cursor, 5);
assert.equal(p.options[5].action, true);

p = read("multi-q2"); // no "│" bar on the question
assert.equal(p.question, "Which stacks should the Reader expand by default?");

p = read("multi-one");
assert.deepEqual(rows(p).slice(-2), ["Submit", "Chat about this"]);
assert.deepEqual(p.context, ["☐ Checks"]);

p = read("single-q3");
assert.equal(p.multi, false);
assert.deepEqual(rows(p), [">Light", "Dark", "Type something.", "Chat about this"]);

p = read("submit"); // the review tab has no footer
assert.equal(p.question, "Review your answers");
assert.deepEqual(rows(p), [">Submit answers", "Cancel"]);
assert.equal(p.esc, false);

p = read("perm-bash");
assert.equal(p.question, "Do you want to proceed?");
assert.deepEqual(p.context, ["mkdir -p out && date > out/stamp.txt"]);
assert.equal(p.options.length, 4);
assert.equal(p.esc && p.tab, true);
assert.equal(p.tool, "Bash command");
assert.deepEqual(p.request, ["mkdir -p out && date > out/stamp.txt"]);

// A long command wraps over 8 rows: every row is kept, and the warning under it is not.
p = read("perm-bash-long");
assert.equal(p.tool, "Bash command");
assert.equal(p.request.length, 8);
assert.equal(p.request[0], "for f in alpha bravo charlie delta echo foxtrot golf hotel");
assert.equal(p.request.at(-1).trim(), 'alphabet, each with its own line"');
assert.deepEqual(p.options.map((o) => o.label), ["Yes", "Yes, and switch to auto mode · auto mode handles these", "No"]);

p = read("perm-edit");
assert.equal(p.question, "Do you want to overwrite note.txt?");
assert.equal(p.options.length, 3);

assert.deepEqual(p.context, []); // not the file's last lines
assert.deepEqual(p.request, []); // a diff is no request to show

p = read("perm-create");
assert.equal(p.question, "Do you want to create README.md?");
assert.deepEqual(p.context, []);

p = read("plan"); // options sit two columns further in; no "Esc to cancel" footer
assert.match(p.question, /^Claude has written up a plan .* proceed\?$/);
assert.deepEqual(rows(p), [">Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"]);

p = read("trust");
assert.match(p.question, /^Quick safety check/);
assert.deepEqual(rows(p), [">No, exit", "Yes, I trust this folder"]);
console.log("prompt screens: ok");
