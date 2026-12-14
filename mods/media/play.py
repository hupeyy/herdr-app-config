#!/usr/bin/env python3
"""Play a video inside a herdr terminal: mpv draws with kitty graphics, this relays its frames.

  play.py <video>

The media viewer runs it in a background terminal (hc run) and peeks that terminal over the tab.

Frames: mpv sends each frame as a new raw image, and the terminal keeps every image it was sent,
so memory would grow by the frame. Here frames alternate between images 1 and 2: each is sent
hidden, placed once complete, and then the other is deleted. Each frame is zlib-compressed
(o=z) on the way, because screen recordings shrink about tenfold and every byte crosses herdr.
Herdr does not read shared-memory frames (t=s), so frames go inline.

Keys: mpv does not read keys from this terminal while its output is a pipe, so this script reads
them and sends commands over mpv's IPC socket: space pause, arrows seek, m mute, Esc or q quit.
Run it with python3 -B: a __pycache__ folder here would reload the mod.
"""
import base64, fcntl, json, os, re, select, signal, socket, struct, subprocess, sys, tempfile
import termios, threading, time, tty, zlib

MPV = next((p for p in ("/opt/homebrew/bin/mpv", "/usr/local/bin/mpv") if os.access(p, os.X_OK)), None)
FFPROBE = next((p for p in ("/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe") if os.access(p, os.X_OK)), None)
# Frame pixels at most (1080p), and frames per second: both are CPU in herdr, which decodes every frame.
MAX_W, MAX_H = 1920, 1080
FPS = 24
START, END = b"\x1b_G", b"\x1b\\"
CHUNK = 4096  # kitty's largest payload per escape
KEYS = {
    b" ": ["cycle", "pause"], b"m": ["cycle", "mute"],
    b"\x1b[C": ["seek", 5], b"\x1b[D": ["seek", -5], b"\x1b[A": ["seek", 30], b"\x1b[B": ["seek", -30],
    b"q": ["quit"], b"\x1b": ["quit"],
}


def size():
    """Cells of this terminal."""
    rows, cols, _, _ = struct.unpack("HHHH", fcntl.ioctl(1, termios.TIOCGWINSZ, b"\0" * 8))
    return cols or 80, rows or 24


def wait_for_view(timeout=10, settle=0.3):
    """The viewer peeks this terminal after starting it (2 s, more on a busy machine or a hidden
    window): its size and cell size are known only after that resize. Waits for the resizes to
    settle so mpv does not get an in-between size."""
    r, w = os.pipe()
    signal.signal(signal.SIGWINCH, lambda *_: os.write(w, b"x"))
    try:
        wait = timeout
        while select.select([r], [], [], wait)[0]:
            os.read(r, 64)
            wait = settle
    finally:
        signal.signal(signal.SIGWINCH, signal.SIG_DFL)
        os.close(r)
        os.close(w)


def cell_pixels():
    """The cell size the viewer reports (CSI 16t), or a typical one when it does not answer.
    stdin must be raw already."""
    os.write(1, b"\x1b[16t")
    reply, end = b"", time.time() + 0.5
    while time.time() < end and not reply.endswith(b"t"):
        if select.select([0], [], [], 0.1)[0]:
            reply += os.read(0, 64)
    m = re.search(rb"\x1b\[6;(\d+);(\d+)t", reply)
    return (int(m.group(2)), int(m.group(1))) if m else (7, 16)


def source_size(path):
    """The video's pixels, or None when ffprobe is missing or cannot read it."""
    if not FFPROBE:
        return None
    try:
        out = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream=width,height", "-of", "csv=p=0", path],
                             capture_output=True, text=True, timeout=10).stdout
        w, h = (int(x) for x in out.strip().split(",")[:2])
        return (w, h) if w > 0 and h > 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def frame_size(cols, rows, cw, ch, source=None):
    """A frame with the terminal's shape, so placing it over every cell does not stretch it. It is
    as large as the terminal and MAX_W x MAX_H allow, but no larger than what shows the source at
    its own size (more pixels would only cost herdr CPU)."""
    w, h = cols * cw, rows * ch
    scale = min(1.0, MAX_W / w, MAX_H / h)
    if source:
        scale = min(scale, max(source[0] / w, source[1] / h))
    return max(64, int(w * scale) // 2 * 2), max(36, int(h * scale) // 2 * 2)


def show(out, keys, payload, slot):
    """Send one complete frame into image `slot`, compressed, then show it and drop the other."""
    data = base64.b64encode(zlib.compress(base64.b64decode(payload), 1))
    cols, rows = size()
    parts = []
    for i in range(0, len(data), CHUNK):
        more = 1 if i + CHUNK < len(data) else 0
        head = (b"a=t,f=%s,s=%s,v=%s,o=z,i=%d,q=2," % (keys[b"f"], keys[b"s"], keys[b"v"], slot)) if i == 0 else b""
        parts.append(START + head + b"m=%d;" % more + data[i:i + CHUNK] + END)
    parts.append(b"\x1b[H" + START + b"a=p,i=%d,p=1,c=%d,r=%d,C=1,z=-1,q=2" % (slot, cols, rows) + END)
    parts.append(START + b"a=d,d=I,i=%d,q=2" % (3 - slot) + END)
    out.write(b"".join(parts))
    out.flush()


def relay(proc, out):
    """Collect mpv's frames (one a=T command and its m=1 chunks each) and show each one."""
    buf, frame, slot, keys = b"", [], 1, None
    while True:
        data = proc.stdout.read1(1 << 20)
        if not data:
            return
        buf = buf + data if buf else data
        pos = 0
        while True:
            start = buf.find(START, pos)
            if start == -1:
                break
            end = buf.find(END, start)
            if end == -1:
                break
            pos = end + 2
            semi = buf.find(b";", start, end)
            ctrl = dict(kv.split(b"=", 1) for kv in buf[start + 3:end if semi == -1 else semi].split(b",") if b"=" in kv)
            if ctrl.get(b"a") == b"T":
                keys, frame = ctrl, []
            elif b"a" in ctrl or keys is None:
                continue  # mpv's own clears: this script owns the images
            if semi != -1:
                frame.append(buf[semi + 1:end])
            if ctrl.get(b"m", b"0") == b"0":
                slot = 3 - slot
                show(out, keys, b"".join(frame), slot)
                keys, frame = None, []
        # mpv's other output (cursor moves, mouse modes) is dropped: only frames reach the terminal.
        last = buf.rfind(b"\x1b", pos)  # an escape split across reads waits for the rest
        buf = buf[last:] if last != -1 else b""


def forward_keys(sock_path, proc):
    """Read keys from this terminal and send them to mpv as IPC commands."""
    sock = None
    while proc.poll() is None:
        if not select.select([0], [], [], 0.2)[0]:
            continue
        data = os.read(0, 64)
        if not data:
            return
        # An arrow arrives as one read; a lone Esc is a read of just b"\x1b".
        cmd = KEYS.get(data) or (KEYS.get(data[:1]) if data[:1] != b"\x1b" else None)
        if not cmd:
            continue
        try:
            if sock is None:
                sock = socket.socket(socket.AF_UNIX)
                sock.connect(sock_path)
            sock.sendall(json.dumps({"command": cmd}).encode() + b"\n")
        except OSError:
            sock = None
            if cmd == ["quit"]:
                proc.terminate()


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: play.py <video>")
    if not MPV:
        sys.exit("mpv is not installed (brew install mpv)")
    wait_for_view()
    old = termios.tcgetattr(0)
    tty.setraw(0)
    out = sys.stdout.buffer
    sock_dir = tempfile.mkdtemp(prefix="herdr-media-")  # private (0700): mpv's socket accepts any command
    sock_path = os.path.join(sock_dir, "mpv.sock")
    try:
        cols, rows = size()
        w, h = frame_size(cols, rows, *cell_pixels(), source_size(sys.argv[1]))
        out.write(b"\x1b[?25l\x1b[2J")
        out.flush()
        proc = subprocess.Popen([MPV, "--vo=kitty", f"--vo-kitty-width={w}", f"--vo-kitty-height={h}",
                                 f"--vo-kitty-cols={cols}", f"--vo-kitty-rows={rows}", "--vo-kitty-alt-screen=no",
                                 "--no-input-terminal", f"--input-ipc-server={sock_path}",
                                 "--keep-open=no", "--really-quiet", f"--vf=fps={FPS}", "--osd-level=1",
                                 sys.argv[1]],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
        threading.Thread(target=forward_keys, args=(sock_path, proc), daemon=True).start()
        relay(proc, out)
        proc.wait()
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, old)
        out.write(START + b"a=d,d=A,q=2" + END + b"\x1b[2J\x1b[H\x1b[?25h")
        out.flush()
        for p in (sock_path, sock_dir):
            try:
                os.unlink(p) if p == sock_path else os.rmdir(p)
            except OSError:
                pass


if __name__ == "__main__":
    main()
