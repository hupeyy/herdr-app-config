#!/usr/bin/env python3
"""python3 -B mods/media/test/play_test.py

Runs play.py in a pseudo-terminal on generated colour clips (red, green, blue; each ends with a
white half second) and reads back the frames it relays. Checks, for each clip in a sequential,
reverse and repeated order: the frames show that clip's colour (the right file plays); the white
end shows, the frame count covers the clip and the player exits by itself (it plays to its end);
the frame size is 1080p for a 1080p source in a Retina-sized peek. Skips when mpv or ffmpeg is missing.
"""
import base64, fcntl, os, re, select, shutil, signal, struct, subprocess, sys, tempfile, termios, time, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
PLAY = os.path.join(HERE, "..", "play.py")
COLS, ROWS, CELL_W, CELL_H = 168, 43, 14, 32  # what herdr's peek reports on a Retina screen
SECONDS, FPS = 3, 24
COLOURS = {"red": (255, 0, 0), "green": (0, 128, 0), "blue": (0, 0, 255), "white": (255, 255, 255)}


def make_clip(folder, name, colour):
    path = os.path.join(folder, f"{name}.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={colour}:s=1920x1080:r=30:d={SECONDS}",
                    "-vf", f"drawbox=enable='gte(t,{SECONDS - 0.5})':c=white:t=fill",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", path], check=True)
    return path


def nearest(rgb):
    return min(COLOURS, key=lambda c: sum((a - b) ** 2 for a, b in zip(rgb, COLOURS[c])))


def run(path, peek_after):
    """Plays path in a pty as herdr would: the terminal starts at 80x24 and the viewer's peek resizes
    it after peek_after seconds. Returns the frames as (w, h, colour name), the seconds it ran and
    whether it exited by itself."""
    master, slave = os.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    proc = subprocess.Popen([sys.executable, "-B", PLAY, path], stdin=slave, stdout=slave, stderr=subprocess.DEVNULL,
                            start_new_session=True)
    started = time.time()
    chunks, end, peeked = [], started + peek_after + SECONDS + 30, False
    while time.time() < end:
        if not peeked and time.time() - started >= peek_after:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
            proc.send_signal(signal.SIGWINCH)
            peeked = True
        if select.select([master], [], [], 0.2)[0]:
            try:
                data = os.read(master, 1 << 20)
            except OSError:
                break
            if not data:  # macOS: the pty reads empty once the player has exited
                break
            if b"\x1b[16t" in data:
                os.write(master, b"\x1b[6;%d;%dt" % (CELL_H, CELL_W))
            chunks.append(data)
        elif proc.poll() is not None:
            break
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    exited = proc.poll() is not None
    took = time.time() - started
    if not exited:
        proc.kill()
    proc.wait(timeout=10)
    os.close(slave)
    out = b"".join(chunks)
    os.close(master)
    frames, cur = [], None
    for ctrl, payload in re.findall(rb"\x1b_G([^;\x1b]*);?([^\x1b]*)\x1b\\", out):
        keys = dict(kv.split(b"=", 1) for kv in ctrl.split(b",") if b"=" in kv)
        if keys.get(b"a") == b"t":
            cur = {"w": int(keys[b"s"]), "h": int(keys[b"v"]), "f": int(keys[b"f"]), "data": [payload]}
        elif cur is not None and b"a" not in keys:
            cur["data"].append(payload)
        else:
            continue
        if keys.get(b"m", b"0") == b"0" and cur is not None:
            raw = zlib.decompress(base64.b64decode(b"".join(cur["data"])))
            bpp = cur["f"] // 8
            x, y = int(cur["w"] * 0.8), cur["h"] // 2
            at = (y * cur["w"] + x) * bpp
            frames.append((cur["w"], cur["h"], nearest(tuple(raw[at:at + 3]))))
            cur = None
    return frames, took, exited


def main():
    if not all(shutil.which(t) or os.access(f"/opt/homebrew/bin/{t}", os.X_OK) for t in ("mpv", "ffmpeg")):
        print("SKIP: mpv or ffmpeg is not installed")
        return 0
    failures = 0
    with tempfile.TemporaryDirectory() as folder:
        clips = {c: make_clip(folder, f"clip-{c}", c) for c in ("red", "green", "blue")}
        order = (sys.argv[1].split(",") if len(sys.argv) > 1
                 else ["red", "green", "blue", "blue", "green", "red", "green", "green", "red", "blue", "green@6"])
        for click in order:  # colour, or colour@seconds for a peek that comes late (busy or hidden window)
            colour, _, late = click.partition("@")
            frames, took, exited = run(clips[colour], float(late or 0.3))
            sizes = {(w, h) for w, h, _ in frames}
            shown = [c for _, _, c in frames]
            body = [c for c in shown if c != "white"]
            checks = {
                "frames show the clicked clip": body and all(c == colour for c in body),
                "the white end shows (played to its end)": shown[-3:] == ["white"] * 3 if len(shown) >= 3 else False,
                "exits by itself, after the clip's length": exited and took >= SECONDS,
                # mpv drops frames to keep time on a busy machine; half still rules out a cut-short clip.
                f"at least {SECONDS * FPS // 2} frames": len(frames) >= SECONDS * FPS // 2,
                "1080p frames": sizes == {(1846, 1080)},
            }
            bad = [k for k, ok in checks.items() if not ok]
            failures += bool(bad)
            print(f"{'FAIL' if bad else 'ok  '} {click:7} {len(frames)} frames {sorted(sizes)} {took:.1f}s {'; '.join(bad)}")
    print("all passed" if not failures else f"{failures} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
