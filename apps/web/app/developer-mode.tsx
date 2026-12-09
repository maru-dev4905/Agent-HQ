'use client';

import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

const KEY = 'agent-hq:developer-mode';

interface DeveloperMode {
  on: boolean;
  set: (on: boolean) => void;
}

const Context = createContext<DeveloperMode>({ on: false, set: () => undefined });

/** Developer Mode (ui-ux §6): raw events are shown only when it is on. Off by default. */
export function useDeveloperMode(): DeveloperMode {
  return useContext(Context);
}

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    return false; // storage blocked: stay off
  }
}

/** Remembers the choice in this browser only (it is a view preference, not a permission). */
export function DeveloperModeProvider({ children }: { children: ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    // Read after mount: the server render cannot know it, and must not show raw data.
    setOn(read());
    const sync = (event: StorageEvent) => {
      if (event.key === KEY) setOn(read());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const set = useCallback((value: boolean) => {
    setOn(value);
    try {
      if (value) window.localStorage.setItem(KEY, 'on');
      else window.localStorage.removeItem(KEY);
    } catch {
      // not remembered; still applies to this page
    }
  }, []);
  return <Context.Provider value={{ on, set }}>{children}</Context.Provider>;
}

export function DeveloperModeToggle() {
  const { on, set } = useDeveloperMode();
  return (
    <label className="dev-toggle">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> Developer Mode
      (원본 Event)
    </label>
  );
}

const SEQUENCE = /^[1-9][0-9]{0,18}$/;

/** Link to the stored event behind something shown, only in Developer Mode (HQ-307). */
export function EvidenceLink(props: { sequence: string | null; label?: string }) {
  const { on } = useDeveloperMode();
  if (!on || props.sequence === null || !SEQUENCE.test(props.sequence)) return null;
  return (
    <Link className="evidence" href={`/events/${props.sequence}`}>
      {props.label ?? '원본 Event'} #{props.sequence}
    </Link>
  );
}
