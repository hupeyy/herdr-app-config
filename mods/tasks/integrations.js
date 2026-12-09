// Which sources the Tasks mod uses: GitHub, Jira and Linear, each on or off from the board's
// Integrations menu. Shared (persisted), so every copy of the mod and a reload see the same choice.

import { shared, setShared } from "herdr";

const KEY = "tasks.integrations";
export const INTEGRATIONS = [["github", "GitHub"], ["jira", "Jira"], ["linear", "Linear"]];
// Alex moved from Jira to Linear on 2026-12-02: Jira stays off until switched back on.
const DEFAULTS = { github: true, jira: false, linear: true };

export const integrations = () => ({ ...DEFAULTS, ...(shared(KEY) ?? {}) });
export const enabled = (name) => integrations()[name] !== false;
export function setEnabled(name, on) {
  setShared(KEY, { ...integrations(), [name]: Boolean(on) });
}
