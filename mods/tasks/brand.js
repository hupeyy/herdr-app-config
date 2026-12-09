// The Jira, GitHub and Linear marks (Simple Icons, CC0; Jira and GitHub in mods/file-icons/brand,
// Linear in icons/). They are one-colour masks: Jira and Linear take their brand colour, raised to
// 3:1 against the surface they sit on; GitHub takes the theme's text colour, as its mark is black or white.

import { svg } from "gpui-kit";
import { contrast } from "./colors.js";

export const JIRA = "mods/file-icons/brand/jira.svg";
export const GITHUB = "mods/file-icons/brand/github.svg";
export const LINEAR = "mods/tasks/icons/linear.svg";
const JIRA_BLUE = "#2684FF";
const JIRA_DEEP = "#0052CC";
const LINEAR_INDIGO = "#5E6AD2";
const LINEAR_LIGHT = "#8F98EE";
const LINEAR_DEEP = "#3E48A8";
const MARK = { jira: JIRA, github: GITHUB, linear: LINEAR };

export function brandColor(t, which, bg = t.background) {
  if (which === "github") return t.foreground;
  if (which === "linear") return [LINEAR_INDIGO, LINEAR_LIGHT, LINEAR_DEEP].find((c) => contrast(c, bg) >= 3) ?? t.foreground;
  return contrast(JIRA_BLUE, bg) >= 3 ? JIRA_BLUE : JIRA_DEEP;
}

export function brand(t, which, size = 13, bg) {
  return svg(MARK[which] ?? JIRA).size(size).flex_none().text_color(brandColor(t, which, bg));
}
