// A workspace (a root in mods/space-tabs) can carry its own integrations and GitHub owner:
// root.integrations = { github, jira, linear } and root.ghOwner. A root without them follows the
// global switches (shared "tasks.integrations") and the default owner. No imports: node tests it.

export const DEFAULTS = { github: true, jira: false, linear: true };
export const DEFAULT_OWNER = "ripplepoint";

export const scoped = (root) => Boolean(root?.integrations);

export function activeRoot(roots, activeId) {
  const list = Array.isArray(roots) ? roots : [];
  return list.find((r) => r.id === activeId) ?? null;
}

export function integrationsFor(root, global) {
  return { ...DEFAULTS, ...(scoped(root) ? root.integrations : global ?? {}) };
}

export const ownerFor = (root) => (typeof root?.ghOwner === "string" && root.ghOwner.trim()) || DEFAULT_OWNER;

// Data that differs per workspace is kept under its own key, so a switch never mixes lists.
export const keyFor = (base, rootId) => (rootId ? `${base}@${rootId}` : base);
