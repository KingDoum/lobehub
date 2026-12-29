import { useEffect, useRef } from 'react';

import type { PetAction } from './useDesktopPetDisplayMood';

export function dropAction(dx: number, dy: number, canPlay: boolean): PetAction {
  if (!canPlay || Math.hypot(dx, dy) < 80) return 'pat';
  if (Math.abs(dy) > Math.abs(dx)) return dy < 0 ? 'stretch' : 'play-cube';
  return 'dance';
}

export function usePetDragFeedback(
  reduced: boolean,
  pet: {
    canPlay: boolean;
    interact?: (action: PetAction) => void;
  },
) {
  const lift = useRef<Animation | undefined>(undefined);
  useEffect(
    () => () => {
      lift.current?.cancel();
      lift.current = undefined;
    },
    [reduced],
  );
  return {
    move(button: HTMLButtonElement, dx: number) {
      if (reduced || lift.current) return;
      lift.current = button.animate?.(
        [
          { transform: 'none' },
          { transform: `translateY(-3px) rotate(${dx < 0 ? 7 : -7}deg) scale(.95)` },
        ],
        { duration: 150, easing: 'ease-out', fill: 'forwards' },
      );
      // Releasing the pointer normally cancels the held pose.
      void lift.current?.finished.catch(() => {});
    },
    finish(button: HTMLButtonElement, released: boolean, dx: number, dy: number) {
      lift.current?.cancel();
      lift.current = undefined;
      if (reduced || !released) return;
      button.animate?.(
        [
          { transform: 'translateY(-3px) scale(.95)' },
          { transform: 'scale(1.04,.92)', offset: 0.35 },
          { transform: 'none' },
        ],
        { duration: 240, easing: 'ease-out' },
      );
      pet.interact?.(dropAction(dx, dy, pet.canPlay));
    },
  };
}
