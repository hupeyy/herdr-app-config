// The parts `hx proof` and `hx ticket` share: flag parsing, the locked append-only store, and
// sending Alex's answer to the agent that asked (the way hx decide answers go).

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fromPanel, oneLine, PANEL_ONLY, route, withLock } from "./decide.mjs";

// --json, --pending, --panel and --all take no value; flags named in `many` collect into a list.
export function parse(argv, many = []) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    const key = a.slice(2);
    if (key === "json" || key === "pending" || key === "panel" || key === "all") { opt[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    if (many.includes(key)) (opt[key] ??= []).push(value);
    else opt[key] = value;
  }
  return { pos, opt };
}

export const need = (v, what) => { if (v === undefined || oneLine(v) === "") throw new Error(`missing ${what} (hx help)`); return v; };

export function print(opt, data, text) {
  process.stdout.write(`${opt.json ? JSON.stringify(data, null, 2) : text}\n`);
  return true;
}

// `path()` is read on every call, so a --store flag set after import still counts.
export function reviewStore({ path, fold, prefix, noun, list }) {
  const read = () => fold(existsSync(path()) ? readFileSync(path(), "utf8") : "");
  const append = (make) => withLock(path(), () => {
    const event = { ...make(fold(existsSync(path()) ? readFileSync(path(), "utf8") : "")), at: new Date().toISOString() };
    appendFileSync(path(), `${JSON.stringify(event)}\n`);
    return event;
  });
  const get = (records, id) => {
    const want = String(id ?? "").toUpperCase().replace(new RegExp(`^${prefix}?-?(\\d+)$`), `${prefix}-$1`);
    const r = records.find((x) => x.id === want);
    if (!r) throw new Error(`no ${noun} ${id} (${list})`);
    return r;
  };
  return { read, append, get, noun };
}

export function askerOf(hx, opt) {
  const own = process.env.HC_TERMINAL_ID;
  if (!opt.asker && !own) return { name: "unknown", terminal: null, space: null };
  const st = hx.state();
  const address = opt.asker ? hx.findAgent(st, opt.asker).address : own;
  const space = hx.where(st, address).space;
  // The workspace (root) the asker works in: panels show only their own workspace's items.
  return { name: hx.displayName(st, address), terminal: address, space: space?.name ?? null, root: space?.root?.id ?? null };
}

// Sends `text` to the asker's pane (or the manager, when that pane is gone) and records the try.
export function deliver(hx, store, r, text) {
  let to = null, fallback = null, error = null, name = null;
  try {
    const st = hx.state();
    ({ to, fallback } = route(hx, st, { owner: "asker", asker: r.asker }));
    name = hx.displayName(st, to);
    const { HC_TERMINAL_ID, ...env } = process.env;
    const note = fallback ? ` (for ${r.asker?.name ?? "the asker"}: ${fallback})` : "";
    hx.run("hc", ["send", to, `${text}${note}`], undefined, env);
  } catch (e) {
    error = oneLine(e.stderr?.toString() || e.message).slice(0, 300);
  }
  return store.append(() => ({ ev: "delivery", id: r.id, of: r.status, to, name, ok: !error, error, fallback }));
}

export const deliveryText = (d, retry) => (d.ok ? `sent to ${d.name ?? d.to}${d.fallback ? ` (${d.fallback})` : ""}`
  : `NOT delivered${d.to ? ` to ${d.name ?? d.to}` : ""}: ${d.error}. Retry: ${retry}`);

const undoMessage = (store, r) => `${store.noun[0].toUpperCase()}${store.noun.slice(1)} ${r.id}: Alex took back the "${r.undone.at(-1).status}" answer. It waits for a new answer from Alex. Do not act on the earlier answer; if you already posted or filed it, tell Alex what to remove.`;

// approve, reject, undo, deliver and withdraw work the same for every queue. Only Alex's panel may
// answer or undo (a relay from a manager or agent is refused). `approveFields(opt, record)` adds a
// queue's own fields to the approve event.
export function answerCommand(hx, store, sub, rest, opt, { isPending, message, retry, approveFields = () => ({}) }) {
  if (["approve", "reject", "undo"].includes(sub) && !fromPanel(opt)) {
    throw new hx.Refused(`only Alex answers a ${store.noun}, in its Developer tools page. ${PANEL_ONLY}`);
  }
  if (sub === "approve" || sub === "reject") {
    const note = rest.slice(1).join(" ").trim();
    if (sub === "reject") need(note, "a note that says what to fix");
    const e = store.append((records) => {
      const r = store.get(records, need(rest[0], "an id"));
      if (!isPending(r)) throw new hx.Refused(`${r.id} is already ${r.status}`);
      return { ev: sub, id: r.id, note, by: "Alex", via: "panel", ...(sub === "approve" ? approveFields(opt, r) : {}) };
    });
    const status = sub === "approve" ? "approved" : "rejected";
    const r = store.get(store.read(), e.id);
    const d = deliver(hx, store, r, message(r));
    return print(opt, { id: e.id, status, delivery: d }, `${status} ${e.id}; ${deliveryText(d, retry)}`);
  }
  if (sub === "undo") {
    const e = store.append((records) => {
      const r = store.get(records, need(rest[0], "an id"));
      if (r.status !== "approved" && r.status !== "rejected") throw new hx.Refused(`${r.id} is ${r.status}: only an approved or rejected answer can be undone`);
      return { ev: "undo", id: r.id, by: "Alex", via: "panel" };
    });
    const r = store.get(store.read(), e.id);
    const d = deliver(hx, store, r, undoMessage(store, r));
    return print(opt, { id: e.id, status: r.status, delivery: d }, `${e.id} waits again; ${deliveryText(d, retry)}`);
  }
  if (sub === "deliver") {
    const r = store.get(store.read(), need(rest[0], "an id"));
    const undone = isPending(r) && r.undone?.length > 0;
    if (r.status !== "approved" && r.status !== "rejected" && !undone) throw new hx.Refused(`${r.id} is ${r.status}: nothing to deliver`);
    const d = deliver(hx, store, r, undone ? undoMessage(store, r) : message(r));
    return print(opt, { id: r.id, delivery: d }, `${r.id}: ${deliveryText(d, retry)}`);
  }
  if (sub === "withdraw") {
    const reason = oneLine(need(opt.reason, "--reason"));
    const e = store.append((records) => {
      const r = store.get(records, need(rest[0], "an id"));
      if (!isPending(r)) throw new hx.Refused(`${r.id} is already ${r.status}`);
      return { ev: "withdraw", id: r.id, reason };
    });
    return print(opt, { id: e.id }, `withdrew ${e.id}`);
  }
  return null;
}
