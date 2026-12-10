// The media viewer: one image, GIF or video at a time, as large as the window allows, with the
// other media of the same page a key press away. Any mod opens it as a dialog:
//   openOverlay({ mod: "media", kind: "dialog", width: 0.94, height: 0.94, frame: "none",
//     props: { index, items: [{ kind: "image" | "gif" | "video", path, name, w, h, url, poster }] } })
// path is relative to the app home (what image() takes). url, when set, is where the media lives
// online. herdr draws no video, so a video is cut into frames (frames.mjs) and drawn one by one,
// without sound; "Open in QuickTime" plays it with sound.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, props, closeOverlay, theme, window } from "herdr";

const FRAMES_DIR = "data/media-frames";
const HELPER = `${appHome()}/mods/media/frames.mjs`;
const BAR = 44;

// One extraction per video for the module's life, shared by every copy of the viewer.
const extractions = new Map();
function extract(path) {
  if (!extractions.has(path)) {
    extractions.set(path, exec("node", [HELPER, `${appHome()}/${path}`, `${appHome()}/${FRAMES_DIR}`], { timeout: 150000 })
      .then((r) => {
        if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
        return JSON.parse(r.stdout);
      })
      .catch((e) => { extractions.delete(path); throw e; }));
  }
  return extractions.get(path);
}

const frameAt = (info, n) => `${FRAMES_DIR}/${info.dir}/${String(n + 1).padStart(5, "0")}.jpg`;
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export default class Media extends View {
  init(p, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.index = Math.max(0, Math.min(p?.index ?? 0, (p?.items?.length ?? 1) - 1));
    this.area = null;
    this.video = null; // { path, state: loading|ready|error, info, frame, playing, error }
    this.ticker = null;
    this.load(cx);
  }

  async close() { this.ticker?.cancel(); }

  items() { return props()?.items ?? []; }
  current() { return this.items()[this.index] ?? null; }

  step(delta, cx) {
    const n = this.items().length;
    if (n < 2) return;
    this.index = (this.index + delta + n) % n;
    this.load(cx);
    cx.notify();
  }

  load(cx) {
    this.stop();
    const item = this.current();
    if (item?.kind !== "video" || !item.path) { this.video = null; return; }
    const video = { path: item.path, state: "loading", frame: 0, playing: false };
    this.video = video;
    cx.spawn(async (cx) => {
      try {
        video.info = await extract(item.path);
        video.state = "ready";
      } catch (e) {
        Object.assign(video, { state: "error", error: String(e.message ?? e).slice(0, 200) });
      }
      if (this.video === video && video.state === "ready") this.play(cx);
      cx.notify();
    });
  }

  play(cx) {
    const v = this.video;
    if (v?.state !== "ready" || v.playing) return;
    if (v.frame >= v.info.count - 1) v.frame = 0;
    v.playing = true;
    // A redraw per frame is the price of video here, so it ticks only while playing and visible.
    this.ticker = cx.timer.every(Math.round(1000 / v.info.fps), (cx) => {
      if (this.video !== v || !v.playing) return;
      if (window()?.visible === false) { this.stop(); cx.notify(); return; }
      if (v.frame >= v.info.count - 1) { this.stop(); cx.notify(); return; }
      v.frame++;
      cx.notify();
    });
  }

  stop() {
    this.ticker?.cancel();
    this.ticker = null;
    if (this.video) this.video.playing = false;
  }

  toggle(cx) {
    if (this.video?.playing) this.stop(); else this.play(cx);
    cx.notify();
  }

  // The largest size with the media's shape that fits the area.
  fit(w, h) {
    const box = this.area ?? { width: 900, height: 600 };
    if (!w || !h) return { w: Math.round(Math.min(box.width, box.height)), h: Math.round(Math.min(box.width, box.height)) };
    const s = Math.min(box.width / w, box.height / h);
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  render(cx) {
    const t = theme();
    const items = this.items();
    const item = this.current();
    const close = () => closeOverlay(props().overlay);
    const button = (id, label, onClick, opts = {}) => h_flex().id(id).h(28).px(10).items_center().rounded(6).flex_none()
      .border_1().border_color(t.border).bg(opts.primary ? t.solid : t.raised).text_color(opts.primary ? t.solid_foreground : t.foreground)
      .text_size(12).cursor_pointer().hover((s) => s.opacity(0.88)).role("button").accessibility_label(opts.label ?? label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onClick(cx)).child(label);

    const header = h_flex().h(BAR).px(12).gap(8).items_center().flex_none().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(item?.name ?? "Nothing to show"))
      .when(items.length > 1, (el) => el
        .child(div().flex_none().text_size(12).text_color(t.dim).child(`${this.index + 1} / ${items.length}`))
        .child(button("prev", "‹", () => this.step(-1, cx), { label: "Previous" }))
        .child(button("next", "›", () => this.step(1, cx), { label: "Next" })))
      .when(Boolean(item?.url), (el) => el.child(button("browser", "Open in browser", (cx) => cx.open_url(item.url))))
      .when(Boolean(item?.path), (el) => el.child(button("app", item.kind === "video" ? "Open in QuickTime" : "Open in Preview",
        () => exec("open", [`${appHome()}/${item.path}`]).catch(() => null))))
      .child(button("close", "Close", close, { label: "Close viewer (Esc)" }));

    return v_flex().id("media").size_full().rounded(8).overflow_hidden().bg(t.popover)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.key === "left") this.step(-1, cx);
        else if (e.key === "right") this.step(1, cx);
        else if (e.key === "space" && this.video) this.toggle(cx);
        else return;
        cx.stop_propagation();
      })
      .child(header)
      .child(div().id("media-area").flex_1().min_h(0).p(12).flex().items_center().justify_center()
        .on_size_change((size, cx) => { this.area = { width: size.width - 24, height: size.height - 24 }; cx.notify(); })
        .child(this.stage(t, item)))
      .when(Boolean(this.video), (el) => el.child(this.controls(t, button, cx)));
  }

  stage(t, item) {
    const note = (text, color = t.dim) => div().text_size(12.5).text_color(color).child(text);
    if (!item) return note("Nothing to show.");
    if (item.kind !== "video") {
      if (!item.path) return note("This image is not downloaded yet.");
      const { w, h } = this.fit(item.w, item.h);
      return image(item.path).w(w).h(h);
    }
    const v = this.video;
    if (v?.state === "ready") {
      const { w, h } = this.fit(v.info.w, v.info.h);
      return image(frameAt(v.info, v.frame)).w(w).h(h);
    }
    if (item.poster) {
      const { w, h } = this.fit(item.w, item.h);
      return v_flex().items_center().gap(8)
        .child(image(item.poster).w(w).h(Math.max(1, h - 28)))
        .child(note(v?.state === "error" ? `Could not play here: ${v.error}` : "Preparing the video…", v?.state === "error" ? t.blocked : t.dim));
    }
    return v?.state === "error" ? note(`Could not play here: ${v.error}`, t.blocked) : note("Preparing the video…");
  }

  controls(t, button, cx) {
    const v = this.video;
    const info = v.info;
    const ready = v.state === "ready";
    const shown = ready ? (v.frame + 1) / info.fps : 0;
    const total = ready ? info.count / info.fps : 0;
    return h_flex().h(BAR).px(12).gap(10).items_center().flex_none().border_t(1).border_color(t.border)
      .child(button("play", v.playing ? "Pause" : "Play", (cx) => this.toggle(cx), { primary: true, label: v.playing ? "Pause (Space)" : "Play (Space)" }))
      .child(div().flex_1().h(4).rounded(2).bg(t.border).overflow_hidden()
        .child(div().h_full().bg(t.accent).w(`${ready ? Math.round((shown / total) * 1000) / 10 : 0}%`)))
      .child(div().flex_none().text_size(11.5).text_color(t.dim)
        .child(ready ? `${fmt(shown)} / ${fmt(total)}${info.truncated ? " (first 1:30)" : ""} · no sound` : "…"));
  }
}
