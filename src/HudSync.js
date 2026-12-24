// One watcher per visible footer. A missed push or stalled RPC must not freeze it.
export function watchHud(sessionID, fetchHud, apply, interval = 15_000) {
  let generation = 0;
  let maxRev = -1;
  let timer;
  let disposed = false;

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, interval);
  }

  function accept(snapshot) {
    if (typeof snapshot?.rev === "number" && snapshot.rev < maxRev) return;
    if (typeof snapshot?.rev === "number") maxRev = snapshot.rev;
    apply(snapshot);
  }

  async function refresh() {
    const request = ++generation;
    schedule();
    let snapshot;
    try {
      snapshot = await fetchHud();
    } catch {
      // Keep the last known state while the shared service reconnects.
      return;
    }
    if (!disposed && request === generation && snapshot?.sessionID === sessionID) {
      accept(snapshot);
    }
  }

  void refresh();
  return {
    pushed(id, rev) {
      if (disposed || id !== sessionID) return;
      if (typeof rev === "number" && rev > maxRev) maxRev = rev;
      generation++;
      schedule();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
