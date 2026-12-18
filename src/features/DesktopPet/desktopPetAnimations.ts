import type { DesktopPetMood } from './position';

export type DesktopPetAnimationId =
  | 'celebrating'
  | 'dance'
  | 'failed'
  | 'idle'
  | 'play-cube'
  | 'sleeping'
  | 'stretch'
  | 'waiting'
  | 'working'
  | 'yawn';

export type DesktopPetDailyAnimationId = 'dance' | 'play-cube' | 'stretch' | 'yawn';

export interface DesktopPetAnimationAsset {
  poster: string;
  video: string;
}

const asset = (name: DesktopPetAnimationId): DesktopPetAnimationAsset => ({
  poster: `/desktop-pet/whale-girl/posters/${name}.webp`,
  video: `/desktop-pet/whale-girl/webm/${name}.webm`,
});

export const DESKTOP_PET_ANIMATIONS: Record<DesktopPetAnimationId, DesktopPetAnimationAsset> = {
  'celebrating': asset('celebrating'),
  'dance': asset('dance'),
  'failed': asset('failed'),
  'idle': asset('idle'),
  'play-cube': asset('play-cube'),
  'sleeping': asset('sleeping'),
  'stretch': asset('stretch'),
  'waiting': asset('waiting'),
  'working': asset('working'),
  'yawn': asset('yawn'),
};

export const DESKTOP_PET_DAILY_ANIMATIONS = [
  'stretch',
  'yawn',
  'play-cube',
  'dance',
] as const satisfies readonly DesktopPetDailyAnimationId[];

export const DESKTOP_PET_DAILY_DELAY_MS = 45_000;
export const DESKTOP_PET_DAILY_MAX_DURATION_MS = 15_000;

const primaryAnimations: Record<DesktopPetMood, DesktopPetAnimationId> = {
  celebrating: 'celebrating',
  connecting: 'idle',
  disconnected: 'failed',
  failed: 'failed',
  idle: 'idle',
  running: 'working',
  sleeping: 'sleeping',
  waiting: 'waiting',
};

export const getPrimaryDesktopPetAnimation = (mood: DesktopPetMood): DesktopPetAnimationId =>
  primaryAnimations[mood];

export const getDesktopPetDailyAnimation = (
  sample: number,
  unavailable: readonly DesktopPetAnimationId[] = [],
): DesktopPetDailyAnimationId | null => {
  const available = DESKTOP_PET_DAILY_ANIMATIONS.filter(
    (animation) => !unavailable.includes(animation),
  );
  if (available.length === 0) return null;

  const bounded = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1) : 0;
  return available[Math.min(Math.floor(bounded * available.length), available.length - 1)]!;
};
