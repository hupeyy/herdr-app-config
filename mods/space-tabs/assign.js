// Which root each space belongs to. Pure: no herdr import, so node tests run it.
// An explicit pick wins, else the root on screen (a new space joins the workspace you are in),
// else the root whose folder holds the space's folders (longest match), else the first root.
// Picks for spaces not listed are kept until every machine's layout is ready: at start spaces()
// is empty for a moment, and dropping picks then sent every space back to one root. An offline
// machine keeps its spaces' picks too.

const norm = (path) => (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export const layoutsLoaded = (machines) =>
  Array.isArray(machines) && machines.length > 0 && machines.every((m) => m.layout === "ready");

// spaces: [{ id, folders: [path] }]
export function assignRoots({ roots, explicit = {}, onScreen = null, spaces, loaded }) {
  const ids = new Set(roots.map((r) => r.id));
  const screen = ids.has(onScreen) ? onScreen : null;
  const next = {};
  if (!loaded) for (const [space, root] of Object.entries(explicit)) if (ids.has(root)) next[space] = root;
  for (const s of spaces) {
    if (ids.has(explicit[s.id])) { next[s.id] = explicit[s.id]; continue; }
    if (screen) { next[s.id] = screen; continue; }
    const folders = s.folders.map(norm).filter(Boolean);
    const match = roots
      .filter((r) => folders.some((f) => f === norm(r.folder) || f.startsWith(`${norm(r.folder)}/`)))
      .sort((a, b) => b.folder.length - a.folder.length)[0];
    next[s.id] = (match ?? roots[0]).id;
  }
  return next;
}
