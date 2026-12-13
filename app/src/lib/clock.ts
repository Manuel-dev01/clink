import { useCallback, useEffect, useRef } from "react";

/** Server-clock estimate from the serverTime in state messages, so countdowns match the server's deadline. */
export function useServerClock(serverTime: number | undefined) {
  const offset = useRef(0);
  useEffect(() => {
    if (serverTime) offset.current = serverTime - Date.now();
  }, [serverTime]);
  return useCallback(() => Date.now() + offset.current, []);
}
