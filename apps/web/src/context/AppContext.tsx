import type { DemoSet } from '@keepwatch/fixtures';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  getDemoSet,
  getRuntimeMode,
  type RuntimeMode,
  setDemoSet as setClientDemoSet,
  subscribeMode,
} from '../api/client';
import { useKeepwatchEvents } from '../api/queries';
import type { IconName } from '../lib/format';

export interface ToastMessage {
  id: number;
  icon: IconName;
  title: string;
  subtitle?: string;
}

interface AppContextValue {
  mode: RuntimeMode;
  demoSet: DemoSet;
  toggleDemoSet: () => void;
  setDemoSet: (set: DemoSet) => void;
  toast: ToastMessage | null;
  showToast: (icon: IconName, title: string, subtitle?: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<RuntimeMode>(() => getRuntimeMode());
  const [demoSet, setDemoSetState] = useState<DemoSet>(() => getDemoSet());
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const timerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);

  useKeepwatchEvents(mode);

  useEffect(() => {
    return subscribeMode(() => {
      setMode(getRuntimeMode());
      setDemoSetState(getDemoSet());
    });
  }, []);

  const setDemoSet = useCallback(
    (next: DemoSet) => {
      setClientDemoSet(next);
      setDemoSetState(next);
      void qc.invalidateQueries();
    },
    [qc],
  );

  const toggleDemoSet = useCallback(() => {
    setDemoSet(demoSet === 'typical' ? 'incident' : 'typical');
  }, [demoSet, setDemoSet]);

  const showToast = useCallback((icon: IconName, title: string, subtitle?: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, icon, title, subtitle });
    timerRef.current = window.setTimeout(() => {
      setToast(null);
      timerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <AppContext.Provider value={{ mode, demoSet, toggleDemoSet, setDemoSet, toast, showToast }}>
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used inside AppProvider');
  return ctx;
}
