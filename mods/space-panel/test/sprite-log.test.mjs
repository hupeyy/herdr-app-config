import test from "node:test";
import assert from "node:assert/strict";
import { changes, flatten } from "../sprite-log.mjs";

const node = (name, sprite, portrait, subgroups = {}) => ({ name, sprite_modified: sprite, portrait_modified: portrait, subgroups });

test("flatten names forms, skips unnamed levels and the #0000 placeholder", () => {
  const f = flatten({ "0000": node("missingno", "x", "x"), "0006": node("Charizard", "a", "b", { "0001": node("Mega_X", "", "c"), "0000": node("", "", "", { "0001": node("Shiny", "d", "") }) }) });
  assert.deepEqual(Object.keys(f).sort(), ["0006", "0006/0000", "0006/0000/0001", "0006/0001"]);
  assert.equal(f["0006/0001"].name, "Charizard (Mega X)");
  assert.equal(f["0006/0000/0001"].name, "Charizard (Shiny)");
});

test("a first date is new, a different date is revised, the same date is nothing", () => {
  const before = flatten({ "0838": node("Carkol", "", "p1"), "0598": node("Ferrothorn", "s1", "p1") });
  const after = flatten({ "0838": node("Carkol", "s1", "p1"), "0598": node("Ferrothorn", "s2", "p1") });
  assert.deepEqual(changes(before, after).map((c) => [c.dex, c.kind, c.isNew]), [[598, "sprite", false], [838, "sprite", true]]);
  assert.deepEqual(changes(after, after), []);
});

test("a form that did not exist before is new; one that lost its sprite is not listed", () => {
  const before = flatten({ "0094": node("Gengar", "s1", "p1") });
  const after = flatten({ "0094": node("Gengar", "", "p1", { "0001": node("Mega", "s1", "") }) });
  assert.deepEqual(changes(before, after).map((c) => [c.name, c.isNew]), [["Gengar (Mega)", true]]);
});
