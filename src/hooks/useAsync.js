import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Runs an async loader, cancels it when inputs change or the component unmounts,
 * and ignores late answers from older calls.
 * @param {(signal: AbortSignal) => Promise<any>} loader
 * @param {any[]} deps
 * @param {{ enabled?: boolean, keepData?: boolean }} [opts]
 */
export function useAsync(loader, deps, { enabled = true, keepData = true } = {}) {
  const [state, setState] = useState({ data: undefined, error: null, loading: enabled });
  const callId = useRef(0);
  const controller = useRef(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const run = useCallback(async () => {
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    const id = ++callId.current;
    setState((s) => ({ data: keepData ? s.data : undefined, error: null, loading: true }));
    try {
      const data = await loaderRef.current(ctrl.signal);
      if (id === callId.current) setState({ data, error: null, loading: false });
      return data;
    } catch (error) {
      if (ctrl.signal.aborted || id !== callId.current) return undefined;
      setState((s) => ({ data: s.data, error, loading: false }));
      return undefined;
    }
     
  }, [keepData]);

  useEffect(() => {
    if (!enabled) {
      setState((s) => ({ ...s, loading: false }));
      return undefined;
    }
    run();
    return () => controller.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled]);

  return { ...state, reload: run };
}
