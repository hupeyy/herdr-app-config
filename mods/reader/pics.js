// Image sizes for the Reader's thumbnails. No herdr import: parse.mjs (node) reads sizes with it
// and main.js lays thumbnails out with it, so test/pics.mjs runs it with plain node.

export const PIC_MAX = { w: 480, h: 320 }; // a thumbnail's largest drawn size
export const PIC_FALLBACK = { w: 220, h: 160 }; // a picture whose size is unknown
export const PIC_PAD = 6; // frame padding on each side
export const PIC_BORDER = 1;

// Pixel size from the file's first bytes (PNG, GIF, JPEG, WebP), or null.
export function imageSize(b) {
  if (!b || b.length < 24) return null;
  const be16 = (i) => (b[i] << 8) | b[i + 1];
  const le16 = (i) => b[i] | (b[i + 1] << 8);
  const be32 = (i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  const tag = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && tag(1, "PNG")) return { w: be32(16), h: be32(20) };
  if (tag(0, "GIF8")) return { w: le16(6), h: le16(8) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + be16(i + 2);
    }
    return null;
  }
  if (tag(0, "RIFF") && tag(8, "WEBP") && b.length >= 30) {
    if (tag(12, "VP8 ")) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    if (tag(12, "VP8L")) return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    if (tag(12, "VP8X")) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  return null;
}

// The drawn size: the picture scaled down (never up) into PIC_MAX, aspect kept.
export function fitPic(size, max = PIC_MAX) {
  if (!(size?.w > 0 && size?.h > 0)) return { ...PIC_FALLBACK };
  const k = Math.min(1, max.w / size.w, max.h / size.h);
  return { w: Math.max(1, Math.round(size.w * k)), h: Math.max(1, Math.round(size.h * k)) };
}

// A pic as items store it: a path string (older items, paths found in text) or { p, w, h }.
export const picOf = (x) => (typeof x === "string" ? { p: x } : x);

// The height a row of thumbnails takes: the tallest framed picture. Rows wrap, so this is one line's.
export function picsRowHeight(pics) {
  if (!pics?.length) return 0;
  return Math.max(...pics.map((x) => fitPic(picOf(x)).h)) + 2 * (PIC_PAD + PIC_BORDER);
}
