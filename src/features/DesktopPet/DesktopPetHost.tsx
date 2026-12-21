'use client';

import { AGENT_CHAT_TOPIC_URL, CHANNEL_URL } from '@lobechat/const';
import { getElectronIpc } from '@lobechat/electron-client-ipc';
import * as stylex from '@stylexjs/stylex';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  memo,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useInRouterContext, useLocation } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { electronSystemService } from '@/services/electron/system';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';
import { getPlatform } from '@/utils/platform';

import { DesktopPetBubble, useDesktopPetMessage } from './DesktopPetBubble';
import { DesktopPetSprite } from './DesktopPetSprite';
import { DesktopPetTopicPanel } from './DesktopPetTopicPanel';
import {
  clampDesktopPetPosition,
  defaultDesktopPetPosition,
  DESKTOP_PET_KEYBOARD_STEP,
  DESKTOP_PET_SIZE,
  type DesktopPetAvoidRect,
  getDesktopPetMood,
} from './position';
import { useDesktopPetDisplayMood } from './useDesktopPetDisplayMood';
import type { DesktopPetSubscriptionResult } from './useDesktopPetStatus';
import { useDesktopPetStatus } from './useDesktopPetStatus';
import { usePetDragFeedback } from './usePetDragFeedback';
import { createDesktopPetWindowConfig } from './windowConfig';

const POSITION_STORAGE_KEY = 'lobechat:desktop-pet-position:v1';
const AVOID_SELECTOR = '[data-testid="chat-input"], [data-testid="prompt-input"]';

const styles = stylex.create({
  button: {
    touchAction: 'none',
    cursor: { 'default': 'grab', ':active': 'grabbing' },
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: '100%',
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    backgroundColor: 'transparent',
  },
  root: {
    position: 'fixed',
    zIndex: 110,
  },
});

const readStoredPosition = (): { x: number; y: number } | null => {
  try {
    const serialized = localStorage.getItem(POSITION_STORAGE_KEY);
    if (!serialized) return null;
    const value = JSON.parse(serialized) as {
      x?: unknown;
      y?: unknown;
    } | null;
    return typeof value?.x === 'number' && typeof value?.y === 'number'
      ? { x: value.x, y: value.y }
      : null;
  } catch {
    return null;
  }
};

const readViewport = () => ({
  height: typeof window === 'undefined' ? 720 : window.innerHeight,
  width: typeof window === 'undefined' ? 1280 : window.innerWidth,
});

const readAvoidRects = (): DesktopPetAvoidRect[] => {
  if (typeof document === 'undefined') return [];
  return [...document.querySelectorAll(AVOID_SELECTOR)].map((element) => {
    const rect = element.getBoundingClientRect();
    return { bottom: rect.bottom, left: rect.left, right: rect.right, top: rect.top };
  });
};

const usePersistentPosition = (size: number) => {
  const [position, setPosition] = useState(() => {
    const viewport = readViewport();
    const avoid = readAvoidRects();
    return clampDesktopPetPosition(
      readStoredPosition() ?? defaultDesktopPetPosition(viewport, avoid, size),
      viewport,
      avoid,
      size,
    );
  });
  const constrain = useCallback(
    (next: { x: number; y: number }, persist = true) => {
      const constrained = clampDesktopPetPosition(next, readViewport(), readAvoidRects(), size);
      setPosition(constrained);
      if (persist) {
        try {
          localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(constrained));
        } catch {
          // A storage-disabled webview still keeps the in-memory position.
        }
      }
      return constrained;
    },
    [size],
  );

  useEffect(() => {
    const onResize = () =>
      setPosition((current) =>
        clampDesktopPetPosition(current, readViewport(), readAvoidRects(), size),
      );
    onResize();
    window.addEventListener('resize', onResize);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    const attachInputs = () => {
      for (const element of document.querySelectorAll(AVOID_SELECTOR)) observer?.observe(element);
    };
    attachInputs();

    const mutations =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            const addedInput = records.some((record) =>
              [...record.addedNodes].some(
                (node) =>
                  node instanceof Element &&
                  (node.matches(AVOID_SELECTOR) || !!node.querySelector(AVOID_SELECTOR)),
              ),
            );
            if (!addedInput) return;
            attachInputs();
            onResize();
          });
    if (document.body) {
      mutations?.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
      mutations?.disconnect();
    };
  }, [size]);

  const reset = () => {
    try {
      localStorage.removeItem(POSITION_STORAGE_KEY);
    } catch {
      // Ignore unavailable storage.
    }
    return constrain(defaultDesktopPetPosition(readViewport(), readAvoidRects(), size));
  };

  return { position, reset, setPosition: constrain };
};

export const isDesktopPetRoute = (pathname: string) =>
  pathname === '/' || /^\/(?:agent|group|chat)(?:\/|$)/.test(pathname);

export const useDesktopPetReducedMotion = () => {
  const [reduced, setReduced] = useState(
    () =>
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return reduced;
};

interface DesktopPetViewProps {
  includeAgentName?: boolean;
  includeTopicTitle?: boolean;
  reducedMotion: boolean;
  size?: number;
  status: DesktopPetSubscriptionResult;
}

export const DesktopPetView = memo<DesktopPetViewProps>(
  ({
    includeAgentName = false,
    includeTopicTitle = false,
    reducedMotion,
    size = DESKTOP_PET_SIZE,
    status,
  }) => {
    const panelId = useId();
    const { position, reset, setPosition } = usePersistentPosition(size);
    const [open, setOpen] = useState(false);
    const petButtonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
      moved: boolean;
      pointerId: number;
      startPosition: { x: number; y: number };
      startX: number;
      startY: number;
    } | null>(null);
    const suppressClickRef = useRef(false);

    const currentMood = getDesktopPetMood({
      connection: status.connection,
      hasCelebration: !!status.celebration,
      summary: status.data?.summary,
    });
    const pet = useDesktopPetDisplayMood(currentMood);
    const { mood } = pet;
    const feedback = usePetDragFeedback(reducedMotion, pet);
    const bubble = useDesktopPetMessage(status, includeTopicTitle);
    // 独立挂载时没有路由上下文，使用同一话题地址跳转。
    const openWithoutRouter = useInRouterContext()
      ? undefined
      : (agentId: string, topicId: string) =>
          window.location.assign(AGENT_CHAT_TOPIC_URL(agentId, topicId));
    useEffect(() => {
      if (open) panelRef.current?.focus();
    }, [open]);

    const close = () => {
      setOpen(false);
      petButtonRef.current?.focus();
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (dragRef.current) return;
      suppressClickRef.current = false;
      dragRef.current = {
        moved: false,
        pointerId: event.pointerId,
        startPosition: position,
        startX: event.clientX,
        startY: event.clientY,
      };
      setOpen(false);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const deltaX = event.clientX - drag.startX;
      const deltaY = event.clientY - drag.startY;
      if (Math.hypot(deltaX, deltaY) > 4) drag.moved = true;
      if (!drag.moved) return;
      feedback.move(event.currentTarget, deltaX);
      suppressClickRef.current = true;
      setPosition({ x: drag.startPosition.x + deltaX, y: drag.startPosition.y + deltaY });
    };

    const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) return;
      const active = dragRef.current;
      if (active.moved)
        feedback.finish(
          event.currentTarget,
          event.type === 'pointerup',
          event.clientX - active.startX,
          event.clientY - active.startY,
        );
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    };

    const onKeyDown = (event: ReactKeyboardEvent) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        close();
        return;
      }
      if (event.target !== petButtonRef.current || !event.key.startsWith('Arrow')) return;
      event.preventDefault();
      const delta =
        event.key === 'ArrowLeft'
          ? [-DESKTOP_PET_KEYBOARD_STEP, 0]
          : event.key === 'ArrowRight'
            ? [DESKTOP_PET_KEYBOARD_STEP, 0]
            : event.key === 'ArrowUp'
              ? [0, -DESKTOP_PET_KEYBOARD_STEP]
              : [0, DESKTOP_PET_KEYBOARD_STEP];
      setPosition({ x: position.x + delta[0], y: position.y + delta[1] });
    };

    const onClick = () => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      setOpen((value) => !value);
    };
    const viewport = readViewport();
    const opensRight = position.x + size / 2 < viewport.width / 2;
    const opensBelow = position.y + size / 2 < viewport.height / 2;

    return (
      <div
        className={stylex.props(styles.root).className}
        style={{ width: size, height: size, left: position.x, top: position.y }}
        onKeyDown={onKeyDown}
      >
        <button
          aria-controls={panelId}
          aria-expanded={open}
          aria-haspopup={'dialog'}
          aria-keyshortcuts={'ArrowLeft ArrowRight ArrowUp ArrowDown'}
          aria-label={bubble.message}
          className={stylex.props(styles.button).className}
          data-desktop-pet={mood}
          ref={petButtonRef}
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
        {!open && (
          <DesktopPetBubble
            {...bubble}
            below={position.y < 76}
            left={opensRight}
            onOpenTopic={openWithoutRouter}
          />
        )}

        {open && (
          <DesktopPetTopicPanel
            canPlay={pet.canPlay}
            celebration={status.celebration}
            connection={status.connection}
            data={status.data}
            error={status.error}
            isStale={status.isStale}
            maxHeight={Math.max(position.y, viewport.height - position.y - size) - 24}
            panelId={panelId}
            placement={opensRight ? 'left' : 'right'}
            privacy={{ includeAgentName, includeTopicTitle }}
            ref={panelRef}
            reminders={status.reminders}
            verticalPlacement={opensBelow ? 'below' : 'above'}
            onClose={close}
            onInteract={pet.interact}
            onOpenTopic={openWithoutRouter}
            onResetPosition={reset}
            onRetry={status.refresh}
            onOpenChannel={
              openWithoutRouter
                ? (row) =>
                    window.location.assign(CHANNEL_URL(row.channelId, row.threadId, row.projectId))
                : undefined
            }
          />
        )}
      </div>
    );
  },
);

DesktopPetView.displayName = 'DesktopPetView';

interface DesktopPetContentProps {
  alerts?: string;
  allowCelebration: boolean;
  enabled: boolean;
  includeAgentName?: boolean;
  includeTopicTitle?: boolean;
  pathname: string;
  reducedMotion: boolean;
  size?: number;
}

const DesktopPetContent = memo<DesktopPetContentProps>(
  ({
    alerts,
    allowCelebration,
    enabled,
    includeAgentName = false,
    includeTopicTitle = false,
    pathname,
    size,
    reducedMotion,
  }) => {
    const status = useDesktopPetStatus({
      alerts,
      allowCelebration,
      enabled: enabled && isDesktopPetRoute(pathname),
      includeAgentName,
      includeTopicTitle,
    });

    if (!enabled || !isDesktopPetRoute(pathname)) return null;
    return (
      <DesktopPetView
        includeAgentName={includeAgentName}
        includeTopicTitle={includeTopicTitle}
        reducedMotion={reducedMotion}
        size={size}
        status={status}
      />
    );
  },
);

const RoutedDesktopPet = memo<Omit<DesktopPetContentProps, 'pathname'>>((props) => {
  const location = useLocation();
  const {
    alerts,
    allowCelebration,
    enabled,
    includeAgentName = false,
    includeTopicTitle = false,
    size,
  } = props;
  const standaloneWindow =
    getPlatform() === 'Windows' && !!getElectronIpc() && !location.pathname.startsWith('/popup/');

  useEffect(() => {
    if (!standaloneWindow) return;
    void electronSystemService
      .configureDesktopPetWindow(
        createDesktopPetWindowConfig({
          alerts,
          allowCelebration,
          enabled,
          includeAgentName,
          includeTopicTitle,
          size,
        }),
      )
      .catch((error: unknown) => console.error('[desktopPet:window]', error));
  }, [
    alerts,
    allowCelebration,
    enabled,
    includeAgentName,
    includeTopicTitle,
    size,
    standaloneWindow,
  ]);

  if (standaloneWindow) return null;
  return <DesktopPetContent {...props} pathname={location.pathname} />;
});

/**
 * The only desktop-pet subscription point. Feature enablement remains false by
 * default until the privacy settings surface explicitly opts the user in.
 */
const DesktopPetHost = () => {
  const inRouter = useInRouterContext();
  const reducedMotion = useDesktopPetReducedMotion();
  const preferencesReady = useUserStore((state) => state.isUserStateInit);
  const signedIn = useUserStore((state) => state.isSignedIn === true);
  const workspaceId = useActiveWorkspaceId();
  const enabled =
    useUserStore(userGeneralSettingsSelectors.desktopPetEnabled) &&
    preferencesReady &&
    signedIn &&
    !workspaceId;
  const alerts = useUserStore(userGeneralSettingsSelectors.desktopPetAlerts);
  const celebrate = useUserStore(userGeneralSettingsSelectors.desktopPetCelebrate);
  const includeAgentName = useUserStore(userGeneralSettingsSelectors.desktopPetShowAgentNames);
  const includeTopicTitle = useUserStore(userGeneralSettingsSelectors.desktopPetShowTopicTitles);
  const size = useUserStore(userGeneralSettingsSelectors.desktopPetSize);
  const props = {
    size,
    alerts,
    allowCelebration: celebrate,
    enabled,
    includeAgentName,
    includeTopicTitle,
    reducedMotion,
  };

  return inRouter ? (
    <RoutedDesktopPet {...props} />
  ) : (
    <DesktopPetContent
      {...props}
      pathname={typeof window === 'undefined' ? '/' : location.pathname}
    />
  );
};

DesktopPetHost.displayName = 'DesktopPetHost';

export default DesktopPetHost;
