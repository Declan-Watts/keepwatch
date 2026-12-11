import { useEffect, useRef } from 'react';
import '../companion/kit.css';
import '../companion/kit.js';
import type { CompanionInstance, CompanionMood, CompanionTone } from '../companion/types';

interface HootProps {
  mood?: CompanionMood;
  size?: number;
  tone?: CompanionTone;
  progress?: number | null;
  className?: string;
  celebrate?: boolean;
}

/**
 * React wrapper over window.KWCompanion (vendored kit).
 * Mounts once per size, updates mood/tone/progress via effects, and destroys cleanly on unmount.
 */
export function Hoot({
  mood = 'idle',
  size = 40,
  tone = 'light',
  progress = null,
  className = '',
  celebrate = false,
}: HootProps) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const apiRef = useRef<CompanionInstance | null>(null);

  // Mount once for a given size; destroy on unmount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mood/tone/progress are synced by separate effects to avoid remounting
  useEffect(() => {
    const el = hostRef.current;
    const kit = window.KWCompanion;
    if (!el || !kit) return;

    const instance = kit.mount(el, {
      character: 'hoot',
      size,
      mood,
      tone,
    });
    if (progress !== null) {
      instance.progress(progress);
    }
    apiRef.current = instance;

    return () => {
      instance.destroy();
      apiRef.current = null;
    };
  }, [size]);

  useEffect(() => {
    apiRef.current?.mood(mood);
  }, [mood]);

  useEffect(() => {
    apiRef.current?.tone(tone);
  }, [tone]);

  useEffect(() => {
    apiRef.current?.progress(progress);
  }, [progress]);

  useEffect(() => {
    if (celebrate) apiRef.current?.celebrate();
  }, [celebrate]);

  return (
    <span
      ref={hostRef}
      className={className}
      style={{ display: 'inline-grid', placeItems: 'center', overflow: 'visible' }}
      aria-hidden="true"
    />
  );
}
