// One watcher per visible footer. A missed push or stalled RPC must not freeze it.
export function watchHud(sessionID, fetchHud, apply, interval = 15_000) {
  let generation = 0;
  let timer;
  let disposed = false;

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, interval);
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
      apply(snapshot);
    }
  }

  void refresh();
  return {
    pushed(id) {
      if (disposed || id !== sessionID) return;
      generation++;
      schedule();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
