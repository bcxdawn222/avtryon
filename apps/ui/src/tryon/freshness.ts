// Is the try-on picture still coming? waiting until the first result frame, then fresh; stale after STALE_MS without
// a new frame; fresh again only after RECOVER_FRAMES new frames (plan PR5b: degrade after 1 s, switch back after 3).

export type Freshness = 'waiting' | 'fresh' | 'stale';

export const STALE_MS = 1000;
export const RECOVER_FRAMES = 3;

export function createFreshness() {
  let state: Freshness = 'waiting';
  let last = 0;
  let since = 0;
  return {
    get state(): Freshness {
      return state;
    },
    frame(now: number): Freshness {
      last = now;
      if (state === 'waiting') state = 'fresh';
      else if (state === 'stale' && ++since >= RECOVER_FRAMES) state = 'fresh';
      return state;
    },
    check(now: number): Freshness {
      if (state === 'fresh' && now - last > STALE_MS) {
        state = 'stale';
        since = 0;
      }
      return state;
    },
  };
}
