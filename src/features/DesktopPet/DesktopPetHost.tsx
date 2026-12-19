'use client';

import { getElectronIpc } from '@lobechat/electron-client-ipc';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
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
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useLocation } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { electronSystemService } from '@/services/electron/system';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';
import { getPlatform } from '@/utils/platform';

import { DesktopPetSprite } from './DesktopPetSprite';
import { DesktopPetTopicPanel } from './DesktopPetTopicPanel';
import {
  clampDesktopPetPosition,
  defaultDesktopPetPosition,
  DESKTOP_PET_KEYBOARD_STEP,
  type DesktopPetAvoidRect,
  getDesktopPetMood,
} from './position';
import { useDesktopPetDisplayMood } from './useDesktopPetDisplayMood';
import type { DesktopPetSubscriptionResult } from './useDesktopPetStatus';
import { useDesktopPetStatus } from './useDesktopPetStatus';
import { createDesktopPetWindowConfig } from './windowConfig';

const POSITION_STORAGE_KEY = 'lobechat:desktop-pet-position:v1';
const AVOID_SELECTOR = '[data-testid="chat-input"], [data-testid="prompt-input"]';

const styles = stylex.create({
  bubble: {
    position: 'absolute',
    insetBlockEnd: 'calc(100% + 5px)',
    maxWidth: 180,
    paddingBlock: 5,
    paddingInline: 9,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    fontSize: 12,
    lineHeight: 1.35,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorBgElevated,
    boxShadow: cssVar.boxShadowTertiary,
    whiteSpace: 'nowrap',
  },
  bubbleLeft: { insetInlineStart: 0 },
  bubbleRight: { insetInlineEnd: 0 },
  button: {
    touchAction: 'none',
    cursor: { 'default': 'grab', ':active': 'grabbing' },
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 88,
    height: 88,
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    backgroundColor: 'transparent',
  },
  root: {
    position: 'fixed',
    zIndex: 110,
    width: 88,
    height: 88,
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

const usePersistentPosition = () => {
  const [position, setPosition] = useState(() => {
    const viewport = readViewport();
    const avoid = readAvoidRects();
    return clampDesktopPetPosition(
      readStoredPosition() ?? defaultDesktopPetPosition(viewport, avoid),
      viewport,
      avoid,
    );
  });
  const constrain = useCallback((next: { x: number; y: number }, persist = true) => {
    const constrained = clampDesktopPetPosition(next, readViewport(), readAvoidRects());
    setPosition(constrained);
    if (persist) {
      try {
        localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(constrained));
      } catch {
        // A storage-disabled webview still keeps the in-memory position.
      }
    }
    return constrained;
  }, []);

  useEffect(() => {
    const onResize = () =>
      setPosition((current) => clampDesktopPetPosition(current, readViewport(), readAvoidRects()));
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
  }, []);

  const reset = () => {
    try {
      localStorage.removeItem(POSITION_STORAGE_KEY);
    } catch {
      // Ignore unavailable storage.
    }
    return constrain(defaultDesktopPetPosition(readViewport(), readAvoidRects()));
  };

  return { position, reset, setPosition: constrain };
};

export const isDesktopPetRoute = (pathname: string) =>
  pathname === '/' || /^\/(?:agent|group|chat)(?:\/|$)/.test(pathname);

export const desktopPetStatusKey = (result: DesktopPetSubscriptionResult): string => {
  if (result.connection === 'unsupported') return 'desktopPet.status.unsupported';
  if (result.connection === 'expired') return 'desktopPet.status.expired';
  if (result.connection === 'loading') return 'desktopPet.status.connecting';
  if (result.error === 'unauthorized') return 'desktopPet.status.unauthorized';
  if (result.error === 'forbidden') return 'desktopPet.status.forbidden';
  if (result.connection === 'error') return 'desktopPet.status.disconnected';
  if (result.celebration) return 'desktopPet.status.celebrating';
  if ((result.data?.summary.waitingForHuman ?? 0) > 0) return 'desktopPet.status.waiting';
  if ((result.data?.summary.failed ?? 0) > 0) return 'desktopPet.status.failed';
  if ((result.data?.summary.running ?? 0) > 0) return 'desktopPet.status.running';
  return 'desktopPet.status.idle';
};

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
  status: DesktopPetSubscriptionResult;
}

export const DesktopPetView = memo<DesktopPetViewProps>(
  ({ includeAgentName = false, includeTopicTitle = false, reducedMotion, status }) => {
    const { t } = useTranslation('common');
    const panelId = useId();
    const { position, reset, setPosition } = usePersistentPosition();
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
    const mood = useDesktopPetDisplayMood(currentMood);
    const message = t(desktopPetStatusKey(status) as any, {
      count:
        (status.data?.summary.waitingForHuman ?? 0) +
        (status.data?.summary.failed ?? 0) +
        (status.data?.summary.running ?? 0),
    });

    useEffect(() => {
      if (open) panelRef.current?.focus();
    }, [open]);

    const close = () => {
      setOpen(false);
      petButtonRef.current?.focus();
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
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
      suppressClickRef.current = true;
      setPosition({ x: drag.startPosition.x + deltaX, y: drag.startPosition.y + deltaY });
    };

    const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) return;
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
    const opensRight = position.x < viewport.width / 2;
    const opensBelow = position.y < viewport.height / 2;

    return (
      <div
        className={stylex.props(styles.root).className}
        style={{ left: position.x, top: position.y }}
        onKeyDown={onKeyDown}
      >
        <button
          aria-controls={panelId}
          aria-expanded={open}
          aria-haspopup={'dialog'}
          aria-keyshortcuts={'ArrowLeft ArrowRight ArrowUp ArrowDown'}
          aria-label={message}
          className={stylex.props(styles.button).className}
          data-desktop-pet={mood}
          ref={petButtonRef}
          title={message}
          type={'button'}
          onClick={onClick}
          onPointerCancel={finishDrag}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishDrag}
        >
          <span
            aria-hidden
            className={
              stylex.props(styles.bubble, opensRight ? styles.bubbleLeft : styles.bubbleRight)
                .className
            }
          >
            {message}
          </span>
          <DesktopPetSprite key={mood} mood={mood} reducedMotion={reducedMotion} />
        </button>

        {open && (
          <DesktopPetTopicPanel
            celebration={status.celebration}
            connection={status.connection}
            data={status.data}
            error={status.error}
            isStale={status.isStale}
            panelId={panelId}
            placement={opensRight ? 'left' : 'right'}
            privacy={{ includeAgentName, includeTopicTitle }}
            ref={panelRef}
            verticalPlacement={opensBelow ? 'below' : 'above'}
            onClose={close}
            onResetPosition={reset}
            onRetry={status.refresh}
          />
        )}
      </div>
    );
  },
);

DesktopPetView.displayName = 'DesktopPetView';

interface DesktopPetContentProps {
  allowCelebration: boolean;
  enabled: boolean;
  includeAgentName?: boolean;
  includeTopicTitle?: boolean;
  pathname: string;
  reducedMotion: boolean;
}

const DesktopPetContent = memo<DesktopPetContentProps>(
  ({
    allowCelebration,
    enabled,
    includeAgentName = false,
    includeTopicTitle = false,
    pathname,
    reducedMotion,
  }) => {
    const status = useDesktopPetStatus({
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
        status={status}
      />
    );
  },
);

const RoutedDesktopPet = memo<Omit<DesktopPetContentProps, 'pathname'>>((props) => {
  const location = useLocation();
  const { allowCelebration, enabled, includeAgentName = false, includeTopicTitle = false } = props;
  const standaloneWindow =
    getPlatform() === 'Windows' && !!getElectronIpc() && !location.pathname.startsWith('/popup/');

  useEffect(() => {
    if (!standaloneWindow) return;
    void electronSystemService
      .configureDesktopPetWindow(
        createDesktopPetWindowConfig({
          allowCelebration,
          enabled,
          includeAgentName,
          includeTopicTitle,
        }),
      )
      .catch((error: unknown) => console.error('[desktopPet:window]', error));
  }, [allowCelebration, enabled, includeAgentName, includeTopicTitle, standaloneWindow]);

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
  const celebrate = useUserStore(userGeneralSettingsSelectors.desktopPetCelebrate);
  const includeAgentName = useUserStore(userGeneralSettingsSelectors.desktopPetShowAgentNames);
  const includeTopicTitle = useUserStore(userGeneralSettingsSelectors.desktopPetShowTopicTitles);
  const props = {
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
