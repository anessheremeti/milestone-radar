import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';

/**
 * Follows an asynchronous discovery run until it finishes.
 * `track(session)` starts following; polling stops on completed/failed (or unmount).
 * Polling backs off a little over time to stay light on the API.
 */
export function useRunPolling({ onFinish } = {}) {
  const [run, setRun] = useState(null);
  const finishRef = useRef(onFinish);
  finishRef.current = onFinish;

  const track = useCallback((session) => setRun(session), []);

  useEffect(() => {
    if (!run || run.status !== 'running') return undefined;
    let cancelled = false;
    let delay = 1000;
    let timer;
    const poll = async () => {
      try {
        const next = await api.session(run.id);
        if (cancelled) return;
        setRun(next);
        if (next.status !== 'running') {
          finishRef.current?.(next);
          return;
        }
      } catch {
        /* transient error: keep polling */
      }
      delay = Math.min(delay * 1.2, 4000);
      timer = setTimeout(poll, delay);
    };
    timer = setTimeout(poll, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Only restart polling when a different run is tracked, not on every progress update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.status === 'running']);

  return { run, track, active: run?.status === 'running' };
}
