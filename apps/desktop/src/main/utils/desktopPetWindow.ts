import type { DesktopPetWindowPlacement } from '@lobechat/electron-client-ipc';
import {
  desktopPetWindowDimensions,
  resolveDesktopPetSize,
} from '@lobechat/electron-client-ipc/types';

const EXPANDED_HEIGHT = 520;
const EXPANDED_WIDTH = 380;

type Point = { x: number; y: number };
type Rect = { height: number; width: number; x: number; y: number };

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(Math.max(value, minimum), Math.max(minimum, maximum));

export const clampDesktopPetWindowPoint = (
  point: Point,
  workArea: Rect,
  dimensions: Pick<Rect, 'width' | 'height'> = desktopPetWindowDimensions(),
): Point => ({
  x: clamp(point.x, workArea.x, workArea.x + workArea.width - dimensions.width),
  y: clamp(point.y, workArea.y, workArea.y + workArea.height - dimensions.height),
});

/**
 * Expand around the pet and use whichever sides have more room in the display
 * work area. Clamping also covers narrow and unusually positioned displays.
 */
export const getExpandedDesktopPetBounds = (
  anchor: Point,
  workArea: Rect,
  size: number = resolveDesktopPetSize(),
): { bounds: Rect; pet: Point; placement: DesktopPetWindowPlacement } => {
  const width = Math.min(EXPANDED_WIDTH, workArea.width);
  const height = Math.min(EXPANDED_HEIGHT, workArea.height);
  const leftRoom = anchor.x - workArea.x;
  const rightRoom = workArea.x + workArea.width - (anchor.x + size);
  const aboveRoom = anchor.y - workArea.y;
  const belowRoom = workArea.y + workArea.height - (anchor.y + size);
  const horizontal = leftRoom >= width - size || leftRoom >= rightRoom ? 'left' : 'right';
  const vertical = aboveRoom >= height - size || aboveRoom >= belowRoom ? 'above' : 'below';
  const x = clamp(
    horizontal === 'left' ? anchor.x - (width - size) : anchor.x,
    workArea.x,
    workArea.x + workArea.width - width,
  );
  const y = clamp(
    vertical === 'above' ? anchor.y - (height - size) : anchor.y,
    workArea.y,
    workArea.y + workArea.height - height,
  );

  return {
    bounds: { height, width, x, y },
    pet: clampDesktopPetWindowPoint(
      {
        x: x + (horizontal === 'left' ? width - size : 0),
        y: y + (vertical === 'above' ? height - size : 0),
      },
      workArea,
      { height: size, width: size },
    ),
    placement: { horizontal, vertical },
  };
};

export const desktopPetTopicPath = (agentId: string, topicId: string) =>
  `/agent/${encodeURIComponent(agentId)}/${encodeURIComponent(topicId)}`;
