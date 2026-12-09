// Runs lastQuestionOf (cut out of parse.mjs) on reply endings.
// node mods/reader/test/question.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const here = new URL(".", import.meta.url).pathname;
const src = readFileSync(`${here}../parse.mjs`, "utf8");
const fn = src.slice(src.indexOf("function lastQuestionOf("), src.indexOf("function toolSummary("));
const shortSrc = src.match(/^const short = .*$/m)[0];
const { lastQuestionOf } = new Function(`${shortSrc}\n${fn}\nreturn { lastQuestionOf };`)();

// A plan list, then other text, then an either/or question: the plan is not its answers.
let q = lastQuestionOf(`Once you're signed in, I will:

1. Read your Linear issues and match each one to a Jira key.
2. Show you a table of every change.
3. Write to Linear only after you approve the table.

Two things to answer now so the table comes out right:

- Direction: I assume Jira is the source of truth and only Linear changes. Is that right?
- Done tickets: should I also close Linear issues whose Jira ticket is now Done, or only sync the 69 open ones?`);
assert.equal(q.open, true);
assert.deepEqual(q.choices, []);

// The list right before the question is its answers.
q = lastQuestionOf(`Two ways to fix it:

1. **Patch the parser.** Small change.
2. **Rewrite the reader.** Bigger.

Which one do you want, or both?`);
assert.deepEqual(q.choices.map((c) => c.label), ["Patch the parser", "Rewrite the reader", "Both"]);

console.log("question tests passed");
