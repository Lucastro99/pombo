import { useCallback, useEffect, useEffectEvent, useRef } from "react";

/**
 * Runs `task` now, then again `intervalMs` after each run settles, skipping
 * runs while the tab is hidden. A new `key` or a call to the returned function
 * aborts the run in flight and starts a fresh one, so a slow response can never
 * overwrite a newer one. A null key stops polling.
 */
export function usePolling<Key extends string>(
  key: Key | null,
  intervalMs: number,
  task: (key: Key, signal: AbortSignal) => Promise<void>,
) {
  const run = useEffectEvent(task);
  const restart = useRef(() => {});

  useEffect(() => {
    if (key === null) return;
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      clearTimeout(timer);
      controller.abort();
      if (document.hidden) return;
      const current = new AbortController();
      controller = current;
      await run(key, current.signal);
      if (!current.signal.aborted) timer = setTimeout(tick, intervalMs);
    };

    const onVisibilityChange = () => {
      if (!document.hidden) tick();
    };
    restart.current = tick;
    document.addEventListener("visibilitychange", onVisibilityChange);
    tick();
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      restart.current = () => {};
    };
  }, [key, intervalMs]);

  return useCallback(() => restart.current(), []);
}
