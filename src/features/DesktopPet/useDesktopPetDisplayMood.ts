'use client';

import { type MouseEvent, useEffect, useState } from 'react';

import type { DesktopPetMood } from './position';

export const DESKTOP_PET_SLEEP_AFTER_IDLE_MS = 5 * 60_000;

export type PetAction = 'dance' | 'pat' | 'play-cube' | 'stretch';

export const useDesktopPetDisplayMood = (mood: DesktopPetMood) => {
  const [sleeping, setSleeping] = useState(false);
  const [reaction, setReaction] = useState<{
    action: PetAction;
    mood: DesktopPetMood;
    sequence: number;
  }>();
  const canPlay = mood === 'idle';
  const canPat = canPlay || mood === 'running';
  const active = reaction?.mood === mood ? reaction : undefined;

  useEffect(() => {
    if (reaction && !active) setReaction(undefined);
    if (!canPlay || active) {
      setSleeping(false);
      return;
    }
    const timer = window.setTimeout(() => setSleeping(true), DESKTOP_PET_SLEEP_AFTER_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [active, canPlay, reaction]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(
      () => setReaction(undefined),
      active.action === 'pat' ? 1800 : 15_000,
    );
    return () => window.clearTimeout(timer);
  }, [active]);

  const interact = (action: PetAction) => {
    if (action === 'pat' ? canPat : canPlay) {
      setReaction((previous) => ({ action, mood, sequence: (previous?.sequence ?? 0) + 1 }));
    }
  };

  const onContextMenu = (event: MouseEvent) => {
    if (!canPat) return;
    event.preventDefault();
    interact('pat');
  };

  return {
    canPlay,
    interact: canPat ? interact : undefined,
    mood: canPlay && sleeping && !active ? ('sleeping' as const) : mood,
    onContextMenu,
    reaction: active,
    stopReaction: () => setReaction(undefined),
  };
};
