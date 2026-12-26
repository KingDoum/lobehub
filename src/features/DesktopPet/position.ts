import { resolveDesktopPetSize } from '@lobechat/electron-client-ipc/types';

import type { DesktopPetConnection } from './petState';

export const DESKTOP_PET_SIZE: number = resolveDesktopPetSize();
export const DESKTOP_PET_MARGIN = 16;
export const DESKTOP_PET_AVOID_GAP = 12;
export const DESKTOP_PET_KEYBOARD_STEP = 16;

export interface DesktopPetPosition {
  x: number;
  y: number;
}

export interface DesktopPetViewport {
  height: number;
  width: number;
}

export interface DesktopPetAvoidRect {
  bottom: number;
  left: number;
  right: number;
  top: number;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(Math.max(value, minimum), Math.max(minimum, maximum));

const overlaps = (position: DesktopPetPosition, avoid: DesktopPetAvoidRect, size: number) =>
  position.x < avoid.right + DESKTOP_PET_AVOID_GAP &&
  position.x + size > avoid.left - DESKTOP_PET_AVOID_GAP &&
  position.y < avoid.bottom + DESKTOP_PET_AVOID_GAP &&
  position.y + size > avoid.top - DESKTOP_PET_AVOID_GAP;

/** Keep the pet inside the viewport and, when possible, off the chat composer. */
export const clampDesktopPetPosition = (
  position: DesktopPetPosition,
  viewport: DesktopPetViewport,
  avoidRects: DesktopPetAvoidRect[] = [],
  size = DESKTOP_PET_SIZE,
): DesktopPetPosition => {
  const minimum = DESKTOP_PET_MARGIN;
  const maximumX = viewport.width - size - minimum;
  const maximumY = viewport.height - size - minimum;
  const initial = {
    x: clamp(position.x, minimum, maximumX),
    y: clamp(position.y, minimum, maximumY),
  };
  const blocking = avoidRects.filter((rect) => overlaps(initial, rect, size));
  if (blocking.length === 0) return initial;

  const candidates: DesktopPetPosition[] = [];
  for (const rect of blocking) {
    candidates.push(
      { x: rect.left - DESKTOP_PET_AVOID_GAP - size, y: initial.y },
      { x: rect.right + DESKTOP_PET_AVOID_GAP, y: initial.y },
      { x: initial.x, y: rect.top - DESKTOP_PET_AVOID_GAP - size },
      { x: initial.x, y: rect.bottom + DESKTOP_PET_AVOID_GAP },
    );
  }

  const safe = candidates
    .map((candidate) => ({
      x: clamp(candidate.x, minimum, maximumX),
      y: clamp(candidate.y, minimum, maximumY),
    }))
    .filter((candidate) => avoidRects.every((rect) => !overlaps(candidate, rect, size)))
    .sort(
      (left, right) =>
        Math.hypot(left.x - initial.x, left.y - initial.y) -
        Math.hypot(right.x - initial.x, right.y - initial.y),
    );

  return safe[0] ?? initial;
};

export const defaultDesktopPetPosition = (
  viewport: DesktopPetViewport,
  avoidRects: DesktopPetAvoidRect[] = [],
  size = DESKTOP_PET_SIZE,
): DesktopPetPosition =>
  clampDesktopPetPosition(
    {
      x: viewport.width - size - 24,
      y: viewport.height - size - 24,
    },
    viewport,
    avoidRects,
    size,
  );

export type DesktopPetMood =
  | 'celebrating'
  | 'connecting'
  | 'disconnected'
  | 'failed'
  | 'idle'
  | 'running'
  | 'sleeping'
  | 'waiting';

export interface DesktopPetMoodSource {
  connection: DesktopPetConnection;
  hasCelebration: boolean;
  summary?: {
    channelRunning?: number;
    failed: number;
    running: number;
    waitingForHuman: number;
  };
}

export const getDesktopPetMood = ({
  connection,
  hasCelebration,
  summary,
}: DesktopPetMoodSource): DesktopPetMood => {
  if (connection === 'disabled') return 'sleeping';
  if (connection === 'loading') return 'connecting';
  if (connection === 'error' || connection === 'expired' || connection === 'unsupported')
    return 'disconnected';
  if ((summary?.waitingForHuman ?? 0) > 0) return 'waiting';
  if ((summary?.failed ?? 0) > 0) return 'failed';
  if (summary?.channelRunning || (summary?.running ?? 0) > 0) return 'running';
  if (hasCelebration) return 'celebrating';
  return 'idle';
};
