import { useSyncExternalStore } from 'react';

const query = '(max-width: 860px)';
const subscribe = (done: () => void) => {
  const list = window.matchMedia(query);
  list.addEventListener('change', done);
  return () => list.removeEventListener('change', done);
};

/** True where the whole staircase would be too small to read. */
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
