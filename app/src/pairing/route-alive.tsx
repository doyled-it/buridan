// Whether the pairing route (invite or join) is still on screen. The paired prompt unmounts on the
// wipe while its start over is still being answered, so the prompt cannot tell "the person left the
// route" from "the wipe cleared the prompt". The route can: it unmounts only when it is popped.

import { createContext, useContext, useEffect, useRef } from 'react';
import type { MutableRefObject, ReactElement, ReactNode } from 'react';

const AliveContext = createContext<MutableRefObject<boolean> | null>(null);

/** Wraps a pairing route. Its ref turns false when the route unmounts. */
export function RouteAlive(p: { children: ReactNode }): ReactElement {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return <AliveContext.Provider value={alive}>{p.children}</AliveContext.Provider>;
}

const ALWAYS = { current: true };

/** The route's flag; always true outside a `RouteAlive`. */
export function useRouteAlive(): MutableRefObject<boolean> {
  return useContext(AliveContext) ?? ALWAYS;
}
