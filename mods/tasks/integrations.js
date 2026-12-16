// Which sources the Tasks mod uses: GitHub, Jira and Linear, each on or off from the board's
// Integrations menu or the workspace's Edit dialog. A workspace with its own settings keeps them on
// its root (workspace.js); the rest share the global switches.

import { shared, setShared } from "herdr";
import { activeRoot, integrationsFor, ownerFor, scoped } from "./workspace.js";

const KEY = "tasks.integrations";
export const INTEGRATIONS = [["github", "GitHub"], ["jira", "Jira"], ["linear", "Linear"]];

export const currentRoot = () => activeRoot(shared("roots"), shared("root.active"));
export const rootId = () => currentRoot()?.id ?? null;
export const integrations = (root = currentRoot()) => integrationsFor(root, shared(KEY));
export const ghOwner = (root = currentRoot()) => ownerFor(root);
export const enabled = (name) => integrations()[name] !== false;
export function setEnabled(name, on) {
  const root = currentRoot();
  if (!scoped(root)) { setShared(KEY, { ...integrations(root), [name]: Boolean(on) }); return; }
  const next = { ...integrations(root), [name]: Boolean(on) };
  setShared("roots", (shared("roots") ?? []).map((r) => (r.id === root.id ? { ...r, integrations: next } : r)));
}
