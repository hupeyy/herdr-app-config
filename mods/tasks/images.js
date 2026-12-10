// Images and videos inside Jira, PR and Linear text. TextView draws no images, so a body is cut
// into markdown pieces and media blocks. fetch-image.mjs downloads each one (with the token its
// service needs) into data/tasks-images, and image() draws it, or a video's poster, from there.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, appHome, openOverlay } from "herdr";

const DIR = "data/tasks-images";
const HELPER = `${appHome()}/mods/tasks/fetch-image.mjs`;

// Groups: 1-3 a markdown image (optionally wrapped in a link) or an <img> tag (optionally in <a>);
// 4 a <video> tag; 5-6 a link to a .mp4/.mov/.webm file; 7 a GitHub attachment alone on its line,
// which GitHub shows as a video.
const MEDIA = new RegExp([
  /(?:\[\s*)?!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)(?:\]\([^)]*\))?|(?:<a\b[^>]*>\s*)?<img\b([^>]*)>(?:\s*<\/a>)?/.source,
  /<video\b([^>]*)>(?:[\s\S]*?<\/video>)?/.source,
  /\[([^\]]*\.(?:mp4|mov|webm))\]\(\s*<?([^)\s>]+)>?\s*\)/.source,
  /^[ \t]*(https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]{36})[ \t]*$/.source,
].join("|"), "gim");
const FENCE = /(```[\s\S]*?```)/;

const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? null;
const unescape = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");

// The body as [{ md }] and [{ img: { url, alt, width } }] pieces, in order. A video is an img
// piece too: the download tells which it is. Code fences stay text.
const pieces = new Map();
export function segments(text) {
  if (pieces.has(text)) return pieces.get(text);
  const out = [];
  for (const part of String(text ?? "").split(FENCE)) {
    if (part.startsWith("```")) { out.push({ md: part }); continue; }
    let last = 0;
    for (const m of part.matchAll(MEDIA)) {
      out.push({ md: part.slice(last, m.index) });
      const tag = m[3] ?? m[4];
      const url = m[2] ?? m[6] ?? m[7] ?? unescape(attr(tag, "src") ?? "");
      const width = Number(tag ? attr(tag, "width") : 0) || null;
      if (url) out.push({ img: { url, alt: m[1] ?? m[5] ?? attr(tag ?? "", "alt") ?? "", width } });
      last = m.index + m[0].length;
    }
    out.push({ md: part.slice(last) });
  }
  const merged = out.filter((p) => p.img || p.md.trim());
  if (pieces.size > 500) pieces.clear();
  pieces.set(text, merged);
  return merged;
}

// key -> { src, state: idle|loading|ready|error, path, w, h, video, poster, error }
const cache = new Map();
const keyOf = (kind, url) => `${kind}:${url}`;
const assetId = (url) => /\/user-attachments\/assets\/([0-9a-f-]{36})/.exec(url)?.[1] ?? null;

// Registers a body's media and returns their keys. html is GitHub's rendered body: its <img> and
// <video> sources are signed or proxied URLs that load without a browser session. An attachment
// is matched to its source by its asset id; other images by position, when the counts agree.
export function trackImages(kind, text, html) {
  const urls = segments(text).filter((p) => p.img).map((p) => p.img.url);
  const sources = html ? [...html.matchAll(/<(img|video)\b[^>]*?\bsrc="([^"]+)"/gi)].map((m) => ({ tag: m[1].toLowerCase(), src: unescape(m[2]) })) : [];
  const ids = urls.map(assetId).filter(Boolean);
  const signedImgs = sources.filter((x) => x.tag === "img" && !ids.some((id) => x.src.includes(id))).map((x) => x.src);
  const plain = urls.filter((u) => !assetId(u));
  return urls.map((url) => {
    const key = keyOf(kind, url);
    if (!cache.has(key)) {
      const id = assetId(url);
      const src = id ? sources.find((x) => x.src.includes(id))?.src
        : signedImgs.length === plain.length ? signedImgs[plain.indexOf(url)] : null;
      cache.set(key, { src: src ?? url, state: "idle" });
    }
    return key;
  });
}

// Downloads every image not yet on disk; onEach runs as each one settles (to redraw).
export function downloadImages(keys, onEach) {
  return Promise.all([...new Set(keys)].map(async (key) => {
    const entry = cache.get(key);
    if (!entry || entry.state === "ready") return;
    entry.promise ??= (async () => {
      entry.state = "loading";
      const [kind, ...rest] = key.split(":");
      try {
        const r = await exec("node", [HELPER, kind, rest.join(":"), entry.src, `${appHome()}/${DIR}`], { timeout: 180000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
        const info = JSON.parse(r.stdout);
        Object.assign(entry, { state: "ready", path: `${DIR}/${info.file}`, w: info.w, h: info.h, video: Boolean(info.video), poster: info.poster ? `${DIR}/${info.poster}` : null });
      } catch (e) {
        Object.assign(entry, { state: "error", error: String(e.message ?? e).slice(0, 160) });
      }
      entry.promise = null; // an error retries on the next load
    })();
    await entry.promise;
    onEach?.();
  }));
}

// The local path of a downloaded image, or null while it is loading or failed (avatars use it).
export function readyImage(kind, url) {
  const entry = url ? cache.get(keyOf(kind, url)) : null;
  return entry?.state === "ready" && !entry.video ? entry.path : null;
}

const labelOf = (img) => img.alt || img.url.split("/").pop().split("?")[0];

const mediaKind = (e) => (e.video ? "video" : e.path.endsWith(".gif") ? "gif" : "image");

// Opens the media viewer on img, with the other downloaded media of the same body a key away.
function enlarge(kind, imgs, img) {
  const items = imgs.flatMap((x) => {
    const e = cache.get(keyOf(kind, x.url));
    return e?.state === "ready" ? [{ kind: mediaKind(e), path: e.path, poster: e.poster, name: labelOf(x), w: e.w, h: e.h, url: x.url }] : [];
  });
  const index = Math.max(0, items.findIndex((x) => x.url === img.url));
  openOverlay({ mod: "media", kind: "dialog", width: 0.94, height: 0.94, frame: "none", props: { items, index } });
}

const markdown = (id, text) => TextView.markdown(id, text || "").selectable(true);

function imageBlock(t, id, kind, img, maxWidth, siblings) {
  const entry = cache.get(keyOf(kind, img.url));
  const label = labelOf(img);
  if (entry?.state !== "ready") {
    const failed = entry?.state === "error";
    return h_flex().id(id).h(30).px(10).gap(6).items_center().rounded(6).border_1().border_color(t.border)
      .text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .tooltip(failed ? `${entry.error}. Click to open it in the browser.` : img.url)
      .on_click((_e, cx) => cx.open_url(img.url))
      .child(div().truncate().child(`${failed ? "Did not load" : "Loading"}: ${label}`));
  }
  // An SVG reports no size: draw it at its tag width, else a badge-like strip.
  const natural = entry.w ?? img.width ?? 240;
  const w = Math.max(16, Math.round(Math.min(natural, img.width ?? natural, maxWidth)));
  const h = Math.round(entry.w && entry.h ? (w * entry.h) / entry.w : w / 4);
  return div().id(id).relative().flex_none().w(w).h(h).rounded(4).overflow_hidden().cursor_pointer()
    .tooltip(`${label} · click to ${entry.video ? "play" : "enlarge"}`)
    .role("button").accessibility_label(`${entry.video ? "Play" : "Enlarge"} ${label}`)
    .on_click(() => enlarge(kind, siblings, img))
    .child(image(entry.poster ?? entry.path).w(w).h(h))
    .when(Boolean(entry.video), (el) => el.child(div().absolute().inset_0().flex().items_center().justify_center()
      .child(div().w(48).h(48).rounded(24).bg(t.solid).text_color(t.solid_foreground).flex().items_center().justify_center()
        .text_size(20).child("▶"))));
}

// Markdown with its images drawn in place. maxWidth: the room the text column has.
export function richMarkdown(t, id, text, kind, maxWidth = 640) {
  const parts = segments(text);
  if (!parts.some((p) => p.img)) return markdown(id, text);
  const imgs = parts.filter((p) => p.img).map((p) => p.img);
  return v_flex().gap(8).children(parts.map((p, i) => (p.img
    ? imageBlock(t, `${id}-img${i}`, kind, p.img, maxWidth, imgs)
    : markdown(`${id}-${i}`, p.md))));
}

// A row of images that are not in the text (Jira attachments nobody placed inline).
export function imageGallery(t, id, kind, imgs, maxWidth) {
  return v_flex().gap(8).children(imgs.map((img, i) => v_flex().gap(4)
    .child(div().text_size(11.5).text_color(t.dim).truncate().child(img.alt))
    .child(imageBlock(t, `${id}-${i}`, kind, img, maxWidth, imgs))));
}
