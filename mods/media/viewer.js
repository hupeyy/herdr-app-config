// The viewer's pure state: which item opens and which one an arrow moves to. No herdr import, so
// plain node tests it (test/viewer.test.mjs).

// An overlay's props come from props(), not from init's first argument: that argument is empty for
// a mod opened with openOverlay, which made every click open (and play) the first item.
export function openIndex(p) {
  const n = p?.items?.length ?? 0;
  const i = Number.isInteger(p?.index) ? p.index : 0;
  return n ? Math.max(0, Math.min(i, n - 1)) : 0;
}

export function stepIndex(index, delta, n) {
  return n < 2 ? index : (index + delta + n) % n;
}

// Runs an async start one call at a time; calls made while one runs keep only the newest argument,
// which runs next (the others resolve to null). Without it, two quick Plays race on the one player
// name and the older video can win. No promise chain (.then); herdr runs a mod's
// microtasks only inside the cx.spawn that awaits them, so the first start must begin at once.
export function latestOnly(start) {
  let running = false;
  let pending = null;
  return async (arg) => {
    pending = { arg };
    if (running) return null;
    running = true;
    try {
      let result = null;
      while (pending) {
        const next = pending.arg;
        pending = null;
        try {
          result = await start(next);
        } catch (e) {
          if (!pending) throw e;
        }
      }
      return result;
    } finally {
      running = false;
    }
  };
}
