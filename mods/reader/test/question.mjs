// Runs lastQuestionOf (cut out of parse.mjs) on reply endings.
// node mods/reader/test/question.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const here = new URL(".", import.meta.url).pathname;
const src = readFileSync(`${here}../parse.mjs`, "utf8");
const fn = src.slice(src.indexOf("function lastQuestionOf("), src.indexOf("function toolSummary("));
const shortSrc = src.match(/^const short = .*$/m)[0];
const { lastQuestionOf, questionsOf, replyShape, waitingOf } = new Function(`${shortSrc}\n${fn}\nreturn { lastQuestionOf, questionsOf, replyShape, waitingOf };`)();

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

// A question mid-reply counts, even when the reply ends on a plain line.
let w = waitingOf(`Rebased the branch on dev.

Should I also drop the old migration?

The build is green.`);
assert.equal(w.text, "Should I also drop the old migration?");
assert.equal(w.all.length, 1);
assert.equal(w.all[0].last, false);

// Several questions anywhere: all are kept, the last one leads, mid ones are counted.
let s = replyShape(`Do you want the fix in this PR?
- **Scope:** is the backend part in, too?

NEXT: wait for your answer`);
assert.deepEqual(s.questions.map((x) => x.text), ["Do you want the fix in this PR?", "Scope: is the backend part in, too?"]);
assert.equal(s.mid, 2);
assert.equal(s.next, "wait for your answer");
assert.equal(s.done, false);

// Code blocks, inline code, URLs, link targets and quotes are not questions.
assert.deepEqual(questionsOf(`Ran it:

\`\`\`bash
curl "https://x.test/a?b=1" # what?
\`\`\`

The flag is \`--dry-run?\` and the page is https://example.com/search?q=why?
See [the docs](https://example.com/q?x=1).
> Did Bryan ask this?`), []);

// A tilde fence hides its question too; a fence opened inside it does not close it.
assert.deepEqual(questionsOf("~~~\n```\nwhy?\n~~~\nReady?"), [{ text: "Ready?", at: 4, last: true }]);

// A quoted question title is not asked; a question in a table cell is.
assert.deepEqual(questionsOf('Added to Learn: "Which log line should alert?"'), []);
assert.deepEqual(questionsOf("| D-1 | business: allow contracts over 10 years? |").map((x) => x.text), ["D-1 | business: allow contracts over 10 years?"]);

// One line with a statement and a question: only the question sentence.
assert.deepEqual(questionsOf("Tests pass. Merge it now?").map((x) => x.text), ["Merge it now?"]);

// A last line whose only "?" is in code asks nothing; an intro with options still does.
assert.equal(waitingOf("Run this to check:\n\n`git status?`"), null);
assert.ok(waitingOf("Pick one:\n\n1. **Patch the parser.** Small.\n2. **Rewrite the reader.** Big."));

// The reply-shape chips.
assert.deepEqual(replyShape("Done: pushed the fix.\n\nNEXT: open the PR"), { questions: [], mid: 0, next: "open the PR", done: true });
assert.equal(replyShape("**Done.** CI is green.").done, true);
assert.equal(replyShape("Pushed the fix. CI is running."), null);
assert.equal(waitingOf("Pushed the fix. CI is running."), null);

// The last-line question keeps its existing shape (choices) and gains the full list.
w = waitingOf(`Two ways to fix it. Is a rewrite in scope?

1. **Patch the parser.** Small change.
2. **Rewrite the reader.** Bigger.

Which one do you want, or both?`);
assert.equal(w.choices.length, 3);
assert.deepEqual(w.all.map((x) => x.last), [false, true]);

console.log("question tests passed");
