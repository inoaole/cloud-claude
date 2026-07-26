export function createRelayLimiter(limits) {
  const active = { total: 0, pty: 0, shell: 0, agent: 0 };

  return {
    acquire(mode) {
      if (!Object.hasOwn(active, mode) || mode === 'total') throw new Error('bad relay mode');
      if (active.total >= limits.total || active[mode] >= limits[mode]) return null;

      active.total += 1;
      active[mode] += 1;
      let released = false;

      return () => {
        if (released) return;
        released = true;
        active.total -= 1;
        active[mode] -= 1;
      };
    },
    counts: () => ({ ...active }),
  };
}
