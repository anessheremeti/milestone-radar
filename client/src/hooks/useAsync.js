import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data with loading/error state and a reload() handle.
 *
 * "Latest request wins": every load gets an increasing id, and only the most recent one may update
 * state. When deps change (or reload() is called) while an older request is still in flight, the
 * older request is aborted and its late result is ignored — so a slow, outdated response can never
 * overwrite a newer one (e.g. switching tabs quickly in the review queue).
 *
 * `fn` receives `{ signal }`, an AbortSignal it can pass on to fetch to cancel the network request.
 */
export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const latestId = useRef(0); // id of the most recent request
  const controller = useRef(null); // AbortController of the request in flight
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort(); // leaving the page: stop the request
    };
  }, []);

  const load = useCallback(async () => {
    const id = ++latestId.current;
    controller.current?.abort(); // a newer request replaces the old one
    const ac = new AbortController();
    controller.current = ac;
    const isCurrent = () => mounted.current && id === latestId.current;

    setState((s) => ({ ...s, loading: true, error: null })); // keep old data visible while loading
    try {
      const data = await fn({ signal: ac.signal });
      if (isCurrent()) setState({ data, error: null, loading: false });
    } catch (error) {
      if (isCurrent()) setState({ data: null, error, loading: false }); // an aborted, outdated request is ignored
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, reload: load };
}
