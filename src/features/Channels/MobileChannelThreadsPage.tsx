'use client';

import { Flexbox, Skeleton, Text } from '@lobehub/ui';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useParams } from 'react-router';

import NotFound from '@/components/404';
import AsyncBoundary from '@/components/AsyncBoundary';
import AsyncError from '@/components/AsyncError';
import MobileContentLayout from '@/components/server/MobileNavLayout';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { canGoBackInApp } from '@/features/NavHeader/useMobileBack';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { cacheScope } from '@/libs/replica';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { visibleChannelDetail } from './channelAccess';
import {
  channelReturnState,
  channelThreadPath,
  resolveChannelThreadBack,
} from './channelNavigation';
import { ChannelThreadList } from './ChannelThreadList';
import {
  channelViewStateKey,
  readChannelViewState,
  rememberChannelViewState,
} from './channelViewState';
import { MobileChannelHeader } from './MobileChannelHeader';
import { activeThreadItems } from './threadList';

function MobileChannelThreadsContent({ scope }: { scope: string }) {
  const { t } = useTranslation('channel');
  const location = useLocation();
  const navigate = useWorkspaceAwareNavigate();
  const { channelId } = useParams<{ channelId: string }>();
  const view = useMemo(() => ({ channelId: channelId ?? '', threadId: null }), [channelId]);
  const sync = channelActions.useFetchDetail(channelId ? view : null);
  const cached = useChannelStore(channelSelectors.detail(view));
  const detail = visibleChannelDetail(cached, sync.error);
  const activeThreadCount = detail ? activeThreadItems(detail).length : 0;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewStateKey = channelViewStateKey({
    channelId: channelId ?? '',
    historyKey: location.key,
    scope,
    surface: 'threads',
  });
  const savedScroll = readChannelViewState(viewStateKey)?.scrollTop;
  const savedScrollTop = useRef(savedScroll);
  const restoredScroll = useRef(savedScroll === undefined);
  const lastScrollTop = useRef(savedScroll ?? 0);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const target = savedScrollTop.current;
    if (!detail || !scroller || restoredScroll.current || target === undefined) return;

    const frame = window.requestAnimationFrame(() => {
      scroller.scrollTop = Math.min(
        target,
        Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      );
      lastScrollTop.current = scroller.scrollTop;
      rememberChannelViewState(viewStateKey, { scrollTop: scroller.scrollTop });
      restoredScroll.current = true;
      savedScrollTop.current = undefined;
    });

    return () => window.cancelAnimationFrame(frame);
  }, [detail, viewStateKey]);

  useEffect(
    () => () => {
      rememberChannelViewState(viewStateKey, { scrollTop: lastScrollTop.current });
    },
    [viewStateKey],
  );

  if (!channelId) return null;

  const goBack = () => {
    const action = resolveChannelThreadBack(location.pathname, location.state, canGoBackInApp());
    if (action.kind === 'history') navigate(-1);
    else navigate(action.to, { replace: true });
  };

  const openThread = (threadId: string) => {
    const target = channelThreadPath(location.pathname, threadId);
    if (!target) return;
    rememberChannelViewState(viewStateKey, {
      scrollTop: scrollerRef.current?.scrollTop ?? lastScrollTop.current,
    });
    navigate(target, { state: channelReturnState('threads', location.key) });
  };

  return (
    <MobileContentLayout style={{ overflow: 'hidden', paddingBottom: 0 }}>
      <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
        <MobileChannelHeader
          archived={detail?.channel.status === 'archived'}
          title={detail?.channel.title || t('title')}
          onBack={goBack}
        />
        <Flexbox
          data-channel-thread-list-scroller
          flex={1}
          ref={scrollerRef}
          style={{
            minHeight: 0,
            overflowY: 'auto',
            paddingBottom: 'calc(12px + env(safe-area-inset-bottom))',
          }}
          onScroll={(event) => {
            lastScrollTop.current = event.currentTarget.scrollTop;
            rememberChannelViewState(viewStateKey, { scrollTop: event.currentTarget.scrollTop });
          }}
        >
          <AsyncBoundary
            data={detail}
            error={sync.error}
            errorVariant={'page'}
            isLoading={!detail && !sync.error}
            loading={
              <Flexbox gap={12} padding={16}>
                <Skeleton height={64} />
                <Skeleton height={64} />
                <Skeleton height={64} />
              </Flexbox>
            }
            onRetry={() => void channelActions.refreshDetail(view)}
          >
            {detail && (
              <>
                {!!sync.error && (
                  <AsyncError
                    align={'start'}
                    error={sync.error}
                    variant={'inline'}
                    onRetry={() => void channelActions.refreshDetail(view)}
                  />
                )}
                <Flexbox horizontal align={'center'} gap={8} paddingBlock={14} paddingInline={16}>
                  <Text fontSize={20} weight={600}>
                    {t('mobile.threads.title')}
                  </Text>
                  <Text fontSize={12} type={'secondary'}>
                    {t('mobile.threads.activeCount', { count: activeThreadCount })}
                  </Text>
                </Flexbox>
                <ChannelThreadList detail={detail} onOpenThread={openThread} />
              </>
            )}
          </AsyncBoundary>
        </Flexbox>
      </Flexbox>
    </MobileContentLayout>
  );
}

function MobileChannelThreads() {
  const location = useLocation();
  const scope = cacheScope.use();

  return <MobileChannelThreadsContent key={`${scope}:${location.key}`} scope={scope} />;
}

export const MobileChannelThreadsPage = () => {
  const ready = useServerConfigStore((state) => state.serverConfigInit);
  const enabled = useServerConfigStore(serverConfigSelectors.enableChannels);
  if (!ready) return <RouteLoading />;
  return enabled ? <MobileChannelThreads /> : <NotFound />;
};
