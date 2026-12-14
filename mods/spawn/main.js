// Spawn: the launcher for on-demand agents. Pick a job, its flags, the model and permission mode;
// Spawn makes a new space whose agent shows in the sidebar like any other. Spawn lists no agents.
// The sidebar's Spawn button (chrome-dev footer) opens this as a dialog.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, home, appHome, props, closeOverlay, shared, setShared, exec, notify } from "herdr";
import { JOBS, MODELS, MODES, jobOf, problem, spawnSpec } from "./jobs.js";

// The last flags, model and mode per job; the PR or task is never kept.
const LAST = "spawn.last";

export default class Spawn extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.target = InputState.new({ placeholder: "RP_25#1459 or a PR link" });
    this.task = TextareaState.new({ placeholder: "What the mod should do, or what to change", rows: 3 });
    this.texts = {};
    for (const input of [this.target, this.task]) input.on("change", (_e, cx) => { this.error = ""; cx.notify(); });
    this.target.on("submit", (_e, cx) => this.submit(cx));
    this.busy = false;
    this.error = "";
    this.pick(shared(LAST)?.job ?? JOBS[0].id);
  }

  pick(id) {
    const job = jobOf(id);
    const last = shared(LAST)?.[job.id] ?? {};
    this.job = job;
    this.flags = { ...(last.flags ?? {}) };
    this.model = last.model ?? job.defaults.model;
    this.mode = last.mode ?? job.defaults.mode;
    this.error = "";
    for (const f of job.flags.filter((f) => f.kind === "text")) {
      this.texts[f.id] ??= InputState.new({ placeholder: f.placeholder });
      this.texts[f.id].set_value(this.flags[f.id] ?? "");
    }
  }

  form() {
    const flags = { ...this.flags };
    for (const f of this.job.flags.filter((f) => f.kind === "text")) flags[f.id] = this.texts[f.id].value().trim();
    const target = this.job.target.multiline ? this.task.value() : this.target.value();
    return { target, flags, model: this.model, mode: this.mode };
  }

  close() {
    closeOverlay(props().overlay);
  }

  // hx makes the space and puts the person's view back where it was.
  submit(cx) {
    if (this.busy) return;
    const form = this.form();
    this.error = problem(this.job, form) ?? "";
    if (this.error) { cx.notify(); return; }
    const spec = spawnSpec(this.job, form, { devRoot: `${home()}/dev`, appHome: appHome() });
    const { target: _t, ...kept } = form;
    setShared(LAST, { ...(shared(LAST) ?? {}), job: this.job.id, [this.job.id]: kept });
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${appHome()}/hx/hx.mjs`, "space", "new", spec.name, "--folder", spec.folder,
        "--agent", spec.argv.join(" "), "--task", spec.task]).catch((e) => ({ code: 1, stderr: String(e) }));
      this.busy = false;
      if (r.code === 0) {
        notify({ title: `Spawned ${spec.name}`, body: spec.task.slice(0, 160) });
        this.close();
      } else {
        this.error = `Spawn failed: ${(r.stderr || r.stdout || "").trim().split("\n").pop()?.slice(0, 160)}`;
        cx.notify();
      }
    });
  }

  chip(t, id, label, on, onClick, tip) {
    return h_flex().id(id).h(28).px(10).gap(6).flex_none().items_center().rounded(7).text_size(12)
      .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : t.surface)
      .text_color(on ? t.foreground : t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
      .role("check_box").checked(on).accessibility_label(label)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_click((_e, cx) => { onClick(); this.error = ""; cx.notify(); })
      .child(label);
  }

  segment(t, id, items, value, set) {
    return h_flex().gap(4).children(items.map((it) => {
      const on = it.id === value;
      return h_flex().id(`${id}-${it.id}`).h(28).px(12).items_center().rounded(7).text_size(12)
        .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : t.surface)
        .text_color(on ? t.foreground : t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
        .role("radio_button").checked(on).accessibility_label(it.label)
        .on_click((_e, cx) => { set(it.id); cx.notify(); })
        .child(it.label);
    }));
  }

  section(t, label, child) {
    return v_flex().gap(6).child(div().text_size(11.5).font_medium().text_color(t.dim).child(label)).child(child);
  }

  field(t, input, width) {
    return h_flex().h(32).px(10).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
      .when(Boolean(width), (el) => el.w(width)).when(!width, (el) => el.flex_1())
      .child(Input.new(input).flex_1().h_full().text_size(12.5).text_color(t.foreground));
  }

  flagRow(t, f) {
    const name = `--${f.id}`;
    if (f.kind === "toggle") return this.chip(t, `flag-${f.id}`, name, Boolean(this.flags[f.id]), () => { this.flags[f.id] = !this.flags[f.id]; }, f.help);
    if (f.kind === "pick") {
      const on = this.flags[f.id] ?? [];
      return h_flex().gap(6).items_center().flex_wrap()
        .child(div().w(70).text_size(12).text_color(t.muted).child(name))
        .children(f.options.map((o) => this.chip(t, `flag-${f.id}-${o}`, o, on.includes(o),
          () => { this.flags[f.id] = on.includes(o) ? on.filter((x) => x !== o) : [...on, o]; }, f.help)));
    }
    return h_flex().gap(6).items_center().tooltip(f.help)
      .child(div().w(70).text_size(12).text_color(t.muted).child(name))
      .child(this.field(t, this.texts[f.id], 200));
  }

  render() {
    const t = theme();
    const job = this.job;
    const form = this.form();
    const ready = !problem(job, form);
    const preview = ready ? spawnSpec(job, form, { devRoot: "~/dev", appHome: "~/.config/herdr-app" }) : null;
    const button = (id, text, onClick, primary, enabled = true) => h_flex().id(id).h(32).px(14).items_center().rounded(8).text_size(12.5)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.surface)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
      .when(!enabled, (el) => el.opacity(0.5))
      .child(text);

    return v_flex().id("spawn-dialog").track_focus(this.handle).size_full().min_h(0).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .child(h_flex().px(20).pt(18).pb(12).gap(12).items_center().flex_none().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Spawn an agent"))
          .child(div().text_size(12).text_color(t.dim).child("It gets its own space in the sidebar.")))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().id("spawn-body").flex_1().min_h(0).px(20).py(14).gap(16).overflow_y_scrollbar()
        .child(this.section(t, "Job", h_flex().gap(6).role("radio_group").children(JOBS.map((j) => {
          const on = j.id === job.id;
          return v_flex().id(`job-${j.id}`).flex_1().px(10).py(8).gap(2).rounded(8)
            .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : t.surface)
            .cursor_pointer().hover((s) => s.bg(t.hover)).role("radio_button").checked(on).accessibility_label(j.label)
            .on_click((_e, cx) => { this.pick(j.id); cx.notify(); })
            .child(div().text_size(12.5).text_color(on ? t.foreground : t.muted).child(j.label))
            .child(div().text_size(11).text_color(t.dim).child(`/${j.skill}`));
        }))))
        .child(this.section(t, job.target.label, job.target.multiline
          ? Textarea.new(this.task).w_full().text_size(12.5)
          : h_flex().child(this.field(t, this.target))))
        .child(this.section(t, "Flags", job.flags.length
          ? v_flex().gap(8)
            .when(job.flags.some((f) => f.kind !== "toggle"), (el) => el.children(job.flags.filter((f) => f.kind !== "toggle").map((f) => this.flagRow(t, f))))
            .child(h_flex().gap(6).flex_wrap().children(job.flags.filter((f) => f.kind === "toggle").map((f) => this.flagRow(t, f))))
          : div().text_size(12).text_color(t.dim).child(`/${job.skill} takes only the PR.`)))
        .child(this.section(t, "Model", this.segment(t, "model", MODELS, this.model, (v) => { this.model = v; })))
        .child(this.section(t, "Permission mode", this.segment(t, "mode", MODES.map((m) => ({ id: m, label: m })), this.mode, (v) => { this.mode = v; })))
        .when(Boolean(preview), (el) => el.child(this.section(t, `Runs in a new space "${preview.name}"`,
          div().px(10).py(8).rounded(7).bg(t.background).border_1().border_color(t.border).text_size(11.5).font_family("monospace").text_color(t.muted)
            .child(`${preview.argv.join(" ")} "${preview.task}"`)))))
      .child(h_flex().px(20).py(12).gap(8).items_center().flex_none().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.blocked).child(this.error))
        .child(button("cancel", "Cancel", () => this.close(), false))
        .child(button("spawn", this.busy ? "Spawning…" : "Spawn agent", (cx) => this.submit(cx), true, !this.busy)));
  }
}
