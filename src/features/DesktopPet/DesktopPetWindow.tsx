'use client';

import type {
  DesktopPetWindowConfig,
  DesktopPetWindowPlacement,
} from '@lobechat/electron-client-ipc';
import { desktopPetWindowDimensions } from '@lobechat/electron-client-ipc/types';
import * as stylex from '@stylexjs/stylex';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { electronSystemService } from '@/services/electron/system';

import { DesktopPetBubble, useDesktopPetMessage } from './DesktopPetBubble';
import { useDesktopPetReducedMotion } from './DesktopPetHost';
import { DesktopPetSprite } from './DesktopPetSprite';
import { DesktopPetTopicPanel } from './DesktopPetTopicPanel';
import { getDesktopPetMood } from './position';
import { useDesktopPetDisplayMood } from './useDesktopPetDisplayMood';
import { useDesktopPetStatus } from './useDesktopPetStatus';
import { usePetDragFeedback } from './usePetDragFeedback';
import { readDesktopPetWindowConfig } from './windowConfig';

const PANEL_ID = 'desktop-pet-window-panel';

const styles = stylex.create({
  button: {
    position: 'absolute',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    backgroundColor: 'transparent',
  },
  root: {
    position: 'fixed',
    inset: 0,
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
});

interface DesktopPetWindowViewProps {
  config: DesktopPetWindowConfig;
}

export const DesktopPetWindowView = ({ config }: DesktopPetWindowViewProps) => {
  const reducedMotion = useDesktopPetReducedMotion();
  const status = useDesktopPetStatus({
    alerts: config.alerts,
    allowCelebration: config.allowCelebration,
    enabled: config.enabled,
    includeAgentName: config.includeAgentName,
    includeTopicTitle: config.includeTopicTitle,
  });
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<DesktopPetWindowPlacement>({
    horizontal: 'left',
    vertical: 'above',
  });
  const drag = useRef<{
    moved: boolean;
    offsetX: number;
    offsetY: number;
    pointerId: number;
    screenX: number;
    screenY: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const currentMood = getDesktopPetMood({
    connection: status.connection,
    hasCelebration: !!status.celebration,
    summary: status.data?.summary,
  });
  const pet = useDesktopPetDisplayMood(currentMood);
  const { mood } = pet;
  const feedback = usePetDragFeedback(reducedMotion, pet);
  const bubble = useDesktopPetMessage(status, config.includeTopicTitle);
  const { width: size, height } = desktopPetWindowDimensions(config);
  const collapse = async () => {
    await electronSystemService.setDesktopPetWindowExpanded(false);
    setOpen(false);
  };
  const collapseSafely = () => {
    void collapse().catch((error: unknown) => console.error('[desktopPet:panel]', error));
  };

  const togglePanel = async () => {
    if (open) {
      await collapse();
      return;
    }
    const nextPlacement = await electronSystemService.setDesktopPetWindowExpanded(true);
    setPlacement(nextPlacement);
    setOpen(true);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (open || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (drag.current) return;
    suppressClick.current = false;
    drag.current = {
      moved: false,
      offsetX: event.clientX - bounds.left,
      offsetY: event.clientY,
      pointerId: event.pointerId,
      screenX: event.screenX,
      screenY: event.screenY,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || open) return;
    if (Math.hypot(event.screenX - current.screenX, event.screenY - current.screenY) > 4) {
      current.moved = true;
      feedback.move(event.currentTarget, event.screenX - current.screenX);
      suppressClick.current = true;
    }
    if (!current.moved) return;
    void electronSystemService
      .moveDesktopPetWindow({
        offsetX: current.offsetX,
        offsetY: current.offsetY,
        screenX: event.screenX,
        screenY: event.screenY,
      })
      .catch((error: unknown) => console.error('[desktopPet:move]', error));
  };

  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const active = drag.current;
    if (active.moved)
      feedback.finish(
        event.currentTarget,
        event.type === 'pointerup',
        event.screenX - active.screenX,
        event.screenY - active.screenY,
      );
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    void togglePanel().catch((error: unknown) => console.error('[desktopPet:panel]', error));
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    collapseSafely();
  };

  const openTopic = async (agentId: string, topicId: string) => {
    await electronSystemService.openDesktopPetTopic({ agentId, topicId });
    setOpen(false);
  };

  const petPosition = open
    ? {
        bottom: placement.vertical === 'above' ? 0 : undefined,
        left: placement.horizontal === 'right' ? 0 : undefined,
        right: placement.horizontal === 'left' ? 0 : undefined,
        top: placement.vertical === 'below' ? 0 : undefined,
      }
    : { left: 0, bottom: 0 };

  return (
    <div className={stylex.props(styles.root).className} onKeyDown={onKeyDown}>
      <button
        aria-controls={PANEL_ID}
        aria-expanded={open}
        aria-haspopup={'dialog'}
        aria-label={bubble.message}
        className={stylex.props(styles.button).className}
        data-desktop-pet={mood}
        style={{ ...petPosition, height: size, width: size }}
        title={bubble.label}
        type={'button'}
        onClick={onClick}
        onContextMenu={pet.onContextMenu}
        onLostPointerCapture={finishDrag}
        onPointerCancel={finishDrag}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
      >
        <DesktopPetSprite
          agents={status.data?.work?.agents}
          key={mood}
          mood={mood}
          reaction={pet.reaction}
          reducedMotion={reducedMotion}
          summary={status.data?.summary}
          onReactionEnd={pet.stopReaction}
        />
      </button>
      {!open && height > size && (
        <DesktopPetBubble
          {...bubble}
          windowed
          onOpenTopic={(agentId, topicId) =>
            void openTopic(agentId, topicId).catch((error: unknown) =>
              console.error('[desktopPet:topic]', error),
            )
          }
        />
      )}

      {open && (
        <DesktopPetTopicPanel
          windowed
          canPlay={pet.canPlay}
          celebration={status.celebration}
          connection={status.connection}
          data={status.data}
          error={status.error}
          isStale={status.isStale}
          panelId={PANEL_ID}
          placement={placement.horizontal}
          reminders={status.reminders}
          size={size}
          verticalPlacement={placement.vertical}
          privacy={{
            includeAgentName: config.includeAgentName,
            includeTopicTitle: config.includeTopicTitle,
          }}
          onClose={collapseSafely}
          onInteract={pet.interact}
          onRetry={status.refresh}
          onOpenChannel={({ channelId, threadId, projectId }) =>
            void electronSystemService
              .openDesktopPetChannel({ channelId, threadId, projectId })
              .then(() => setOpen(false))
              .catch((error: unknown) => console.error('[desktopPet:channel]', error))
          }
          onOpenTopic={(agentId, topicId) =>
            void openTopic(agentId, topicId).catch((error: unknown) =>
              console.error('[desktopPet:topic]', error),
            )
          }
        />
      )}
    </div>
  );
};

const DesktopPetWindow = () => {
  const [config] = useState(() => readDesktopPetWindowConfig(window.location.search));

  useLayoutEffect(() => {
    const rootBackground = document.documentElement.style.backgroundColor;
    const bodyBackground = document.body.style.backgroundColor;
    document.documentElement.style.backgroundColor = 'transparent';
    document.body.style.backgroundColor = 'transparent';
    return () => {
      document.documentElement.style.backgroundColor = rootBackground;
      document.body.style.backgroundColor = bodyBackground;
    };
  }, []);

  return <DesktopPetWindowView config={config} />;
};

export default DesktopPetWindow;
