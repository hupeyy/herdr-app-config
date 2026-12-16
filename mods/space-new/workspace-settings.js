// A workspace's own integrations and GitHub owner (see mods/tasks/workspace.js, which reads them).
// No imports: node tests it.

export const SOURCES = [["github", "GitHub"], ["linear", "Linear"], ["jira", "Jira"]];
const DEFAULTS = { github: true, jira: false, linear: true };
export const DEFAULT_OWNER = "ripplepoint";

// What the dialog starts with: the root's own settings, else what the global switches say now.
export function initialSettings(root, global) {
  const scoped = Boolean(root?.integrations);
  return {
    scoped,
    integrations: { ...DEFAULTS, ...(scoped ? root.integrations : global ?? {}) },
    owner: root?.ghOwner ?? "",
  };
}

// The fields to save on the root. A root without settings that the person left alone gets none,
// so it keeps following the global switches.
export function settingsPatch({ scoped, touched, integrations, owner }) {
  if (!scoped && !touched) return {};
  const ghOwner = String(owner ?? "").trim();
  return { integrations: { ...DEFAULTS, ...integrations }, ...(ghOwner ? { ghOwner } : { ghOwner: undefined }) };
}

// GitHub user and org names: letters, digits and single dashes, at most 39 characters.
export const validOwner = (owner) => owner === "" || /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(owner);
