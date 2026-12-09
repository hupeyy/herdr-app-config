// Jira context for a decision group: the ticket's summary and status, read with the jiratui
// credentials. A mod cannot import another mod's files, so this repeats the small part of
// mods/tasks/data.js it needs.
import { home, readTextFile } from "herdr";

export const JIRA_TTL = 10 * 60 * 1000;

// "RIPPLE-4710" in a ticket label; null for groups that are not Jira tickets (LOCAL-CI, No ticket).
// RipplePoint's tickets live in Linear (team RPT, was RIP: Linear redirects the old keys); RIPPLE-<n> stays on Jira.
export const LINEAR_KEY = /^(RPT|RIP)-\d+$/i;
export const linearUrl = (key) => `https://linear.app/ripplepoint/issue/${key.toUpperCase().replace(/^RIP-/, "RPT-")}`;

export const jiraKey = (ticket) => String(ticket ?? "").match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] ?? null;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Credentials are ASCII; other characters would need UTF-8 bytes first.
function base64(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const n = (text.charCodeAt(i) << 16) | ((text.charCodeAt(i + 1) || 0) << 8) | (text.charCodeAt(i + 2) || 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < text.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < text.length ? B64[n & 63] : "=";
  }
  return out;
}

async function config() {
  const text = await readTextFile(`${home()}/.config/jiratui/config.yaml`);
  if (!text) throw new Error("no ~/.config/jiratui/config.yaml");
  const c = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) c[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^["']|["']$/g, "");
  }
  return { base: c.jira_api_base_url.replace(/\/+$/, ""), auth: `Basic ${base64(`${c.jira_api_username}:${c.jira_api_token}`)}` };
}

// { summary, status, category, url }. Throws when Jira cannot be reached or has no such ticket.
export async function fetchTicket(key) {
  const { base, auth } = await config();
  const response = await fetch(`${base}/rest/api/3/issue/${key}?fields=summary,status`, { headers: { Authorization: auth, Accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const f = (await response.json()).fields ?? {};
  return { summary: f.summary ?? "", status: f.status?.name ?? "", category: f.status?.statusCategory?.key ?? "", url: `${base}/browse/${key}` };
}
