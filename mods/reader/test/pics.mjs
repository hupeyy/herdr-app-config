// Thumbnail sizes: headers read right, and a row with an image is as tall as its framed picture,
// so the rows after it lay out below it.
// node mods/reader/test/pics.mjs
import assert from "node:assert/strict";
import { fitPic, imageSize, picsRowHeight, PIC_MAX, PIC_FALLBACK, PIC_PAD, PIC_BORDER } from "../pics.js";

const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const jpg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x40, 0x01, 0xf0, 0x00]), Buffer.alloc(20)]);

assert.deepEqual(imageSize(png(1922, 1660)), { w: 1922, h: 1660 });
assert.deepEqual(imageSize(jpg(800, 600)), { w: 800, h: 600 });
assert.deepEqual(imageSize(gif), { w: 320, h: 240 });
assert.equal(imageSize(Buffer.from("not an image at all, plain text")), null);

// Alex's screenshot (1922 x 1660) is height-bound: 320 tall, aspect kept.
assert.deepEqual(fitPic({ w: 1922, h: 1660 }), { w: 371, h: 320 });
assert.deepEqual(fitPic({ w: 3000, h: 400 }), { w: PIC_MAX.w, h: 64 }); // width-bound
assert.deepEqual(fitPic({ w: 100, h: 50 }), { w: 100, h: 50 }); // never scaled up
assert.deepEqual(fitPic({}), PIC_FALLBACK);

const frame = 2 * (PIC_PAD + PIC_BORDER);
assert.equal(picsRowHeight([]), 0);
assert.equal(picsRowHeight([{ p: "a.png", w: 1922, h: 1660 }]), 320 + frame);
assert.equal(picsRowHeight([{ p: "a.png", w: 100, h: 50 }, { p: "b.png", w: 1000, h: 2000 }]), 320 + frame); // the tallest
assert.equal(picsRowHeight(["old/path.png"]), PIC_FALLBACK.h + frame); // a bare path from an older item
console.log("pics: ok");
