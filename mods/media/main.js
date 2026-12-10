// The media viewer: one image, GIF or video at a time, as large as the window allows, with the
// other media of the same page a key press away. Any mod opens it as a dialog:
//   openOverlay({ mod: "media", kind: "dialog", width: 0.94, height: 0.94, frame: "none",
//     props: { index, items: [{ kind: "image" | "gif" | "video", path, name, w, h, url, poster }] } })
// path is relative to the app home (what image() takes). url, when set, is where the media lives
// online. herdr has no video element, so Play runs play.py (mpv drawing with kitty graphics) in a
// background terminal and peeks that terminal over the tab: sound, seeking (arrows), pause (space).
// Esc or q ends it. A window outside herdr cannot work: herdr runs fullscreen, and macOS shows no
// other app's window over a fullscreen Space.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, props, closeOverlay, theme, terminals, run } from "herdr";

const NAME = "herdr-media";
const BAR = 44;
const pause = (s) => exec("sleep", [String(s)]).catch(() => null);

// One player at a time: a new Play ends the open one (terminal names are unique).
async function play(path) {
  await exec("hc", ["kill", NAME]).catch(() => null);
  const start = () => exec("hc", ["run", "--json", "--bg", "--no-parent", "--no-notify", "--rm", "--name", NAME,
    "--cwd", `${appHome()}/mods/media`, "--", "/usr/bin/python3", "-B", `${appHome()}/mods/media/play.py`, `${appHome()}/${path}`]);
  let r = await start();
  // A killed player holds its name until it has exited.
  for (let i = 0; i < 10 && r.code !== 0 && /name_taken/.test(r.stdout + r.stderr); i++) {
    await pause(0.1);
    r = await start();
  }
  const address = r.code === 0 ? JSON.parse(r.stdout).address : null;
  if (!address) throw new Error(r.stderr.trim() || r.stdout.trim() || `hc run: exit ${r.code}`);
  // The window learns of a new terminal a moment after core starts it.
  for (let i = 0; i < 20; i++) {
    if (terminals().some((t) => t.address === address)) return run("terminal.peek", { terminal: address });
    await pause(0.15);
  }
  throw new Error("The player started but herdr did not show it.");
}

export default class Media extends View {
  init(p, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.index = Math.max(0, Math.min(p?.index ?? 0, (p?.items?.length ?? 1) - 1));
    this.area = null;
    this.error = "";
    if (this.current()?.kind === "video") this.play(cx);
  }

  items() { return props()?.items ?? []; }
  current() { return this.items()[this.index] ?? null; }

  step(delta, cx) {
    const n = this.items().length;
    if (n < 2) return;
    this.index = (this.index + delta + n) % n;
    this.error = "";
    cx.notify();
  }

  play(cx) {
    const item = this.current();
    if (item?.kind !== "video" || !item.path) return;
    this.error = "";
    cx.spawn(async (cx) => {
      try { await play(item.path); } catch (e) { this.error = String(e.message ?? e).slice(0, 200); }
      cx.notify();
    });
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
    const video = item?.kind === "video";

    const header = h_flex().h(BAR).px(12).gap(8).items_center().flex_none().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(item?.name ?? "Nothing to show"))
      .when(items.length > 1, (el) => el
        .child(div().flex_none().text_size(12).text_color(t.dim).child(`${this.index + 1} / ${items.length}`))
        .child(button("prev", "‹", () => this.step(-1, cx), { label: "Previous" }))
        .child(button("next", "›", () => this.step(1, cx), { label: "Next" })))
      .when(video && Boolean(item.path), (el) => el.child(button("play", "Play", (cx) => this.play(cx), { primary: true, label: "Play (Space)" })))
      .when(Boolean(item?.url), (el) => el.child(button("browser", "Open in browser", (cx) => cx.open_url(item.url))))
      .when(Boolean(item?.path), (el) => el.child(button("app", video ? "Open in QuickTime" : "Open in Preview",
        () => exec("open", [`${appHome()}/${item.path}`]).catch(() => null))))
      .child(button("close", "Close", close, { label: "Close viewer (Esc)" }));

    return v_flex().id("media").size_full().rounded(8).overflow_hidden().bg(t.popover)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.key === "left") this.step(-1, cx);
        else if (e.key === "right") this.step(1, cx);
        else if ((e.key === "space" || e.key === "enter") && video) this.play(cx);
        else return;
        cx.stop_propagation();
      })
      .child(header)
      .child(div().id("media-area").flex_1().min_h(0).p(12).flex().items_center().justify_center()
        .on_size_change((size, cx) => { this.area = { width: size.width - 24, height: size.height - 24 }; cx.notify(); })
        .child(this.stage(t, item, cx)))
      .when(Boolean(this.error), (el) => el.child(div().px(12).py(8).flex_none().border_t(1).border_color(t.border)
        .text_size(12).text_color(t.blocked).child(this.error)));
  }

  stage(t, item, cx) {
    const note = (text) => div().text_size(12.5).text_color(t.dim).child(text);
    if (!item) return note("Nothing to show.");
    const picture = item.kind === "video" ? item.poster : item.path;
    if (!picture) return note(item.kind === "video" ? "No poster for this video: press Play." : "This image is not downloaded yet.");
    const { w, h } = this.fit(item.w, item.h);
    if (item.kind !== "video") return image(picture).w(w).h(h);
    return div().id("poster").relative().w(w).h(h).cursor_pointer().tooltip("Play")
      .on_click((_e, cx) => this.play(cx))
      .child(image(picture).w(w).h(h))
      .child(div().absolute().inset_0().flex().items_center().justify_center()
        .child(div().w(72).h(72).rounded(36).bg(t.solid).text_color(t.solid_foreground).flex().items_center().justify_center()
          .text_size(30).child("▶")));
  }
}
