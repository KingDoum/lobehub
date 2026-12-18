'use client';

import { useEffect, useReducer } from 'react';

import type { DesktopPetMood } from './position';

export const DESKTOP_PET_SLEEP_AFTER_IDLE_MS = 5 * 60_000;

interface DesktopPetRestState {
  mood: DesktopPetMood;
  sleeping: boolean;
}

type DesktopPetRestAction = { mood: DesktopPetMood; type: 'sync' } | { type: 'sleep' };

const desktopPetRestReducer = (
  state: DesktopPetRestState,
  action: DesktopPetRestAction,
): DesktopPetRestState => {
  if (action.type === 'sync') {
    return state.mood === action.mood
      ? state
      : {
          mood: action.mood,
          sleeping: false,
        };
  }
  if (state.mood !== 'idle' || state.sleeping) return state;
  return { ...state, sleeping: true };
};

/**
 * Adds an ambient sleep pose after a long uninterrupted idle period. Any real
 * task or connection state wakes the pet immediately and restarts the idle clock.
 */
export const useDesktopPetDisplayMood = (mood: DesktopPetMood): DesktopPetMood => {
  const [state, dispatch] = useReducer(desktopPetRestReducer, {
    mood,
    sleeping: false,
  });

  useEffect(() => {
    dispatch({ mood, type: 'sync' });
    if (mood !== 'idle') return;

    const timer = window.setTimeout(() => {
      dispatch({ type: 'sleep' });
    }, DESKTOP_PET_SLEEP_AFTER_IDLE_MS);

    return () => window.clearTimeout(timer);
  }, [mood]);

  return state.mood === mood && state.sleeping ? 'sleeping' : mood;
};
