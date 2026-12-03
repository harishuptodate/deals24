type PendingToggle = {
  confirmed: boolean;
  desired: boolean;
  version: number;
  resolve: (saved: boolean) => void;
  reject: (error: unknown) => void;
  done: Promise<void>;
  finish: () => void;
};

// One request per alert at a time; clicks during a request collapse to the latest intent.
export function createAlertToggleQueue(
  save: (id: string, active: boolean) => Promise<{ active: boolean }>,
  onChange: (id: string, active: boolean) => void,
) {
  const pending = new Map<string, PendingToggle>();
  let disposed = false;

  const run = async (id: string, entry: PendingToggle) => {
    while (!disposed) {
      const version = entry.version;
      try {
        const updated = await save(id, entry.desired);
        if (disposed) return;
        entry.confirmed = updated.active;
        if (version !== entry.version) continue;
        onChange(id, entry.confirmed);
        entry.resolve(true);
      } catch (error) {
        if (disposed) return;
        if (version !== entry.version) continue;
        onChange(id, entry.confirmed);
        entry.reject(error);
      }
      pending.delete(id);
      entry.finish();
      return;
    }
  };

  return {
    set(id: string, confirmed: boolean, active: boolean): Promise<boolean> {
      if (disposed) return Promise.resolve(false);
      let entry = pending.get(id);
      const isNew = !entry;
      if (!entry) {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => { finish = resolve; });
        entry = { confirmed, desired: active, version: 0, resolve: () => {}, reject: () => {}, done, finish };
        pending.set(id, entry);
      }
      entry.resolve(false);
      entry.desired = active;
      entry.version += 1;
      const result = new Promise<boolean>((resolve, reject) => {
        entry.resolve = resolve;
        entry.reject = reject;
      });
      onChange(id, active);
      if (isNew) void run(id, entry);
      return result;
    },
    desired(id: string) { return pending.get(id)?.desired; },
    async wait(id: string) { await pending.get(id)?.done; },
    dispose() {
      disposed = true;
      for (const entry of pending.values()) {
        entry.resolve(false);
        entry.finish();
      }
      pending.clear();
    },
  };
}
