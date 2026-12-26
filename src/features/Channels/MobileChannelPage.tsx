'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon } from '@lobehub/ui';
import { Hash, MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useParams } from 'react-router';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import NotFound from '@/components/404';
import MobileContentLayout from '@/components/server/MobileNavLayout';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { EntityLinkHostProvider } from '@/features/EntityLink/host';
import { canGoBackInApp } from '@/features/NavHeader/useMobileBack';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { visibleChannelDetail } from './channelAccess';
import { ChannelConversation } from './ChannelConversation';
import {
  channelReturnState,
  channelThreadPath,
  channelThreadsPath,
  resolveChannelMainBack,
  resolveChannelThreadBack,
} from './channelNavigation';
import { MobileChannelHeader } from './MobileChannelHeader';
import { threadTitle } from './threadTitle';

/**
 * One Channel on mobile: the conversation alone, full screen.
 *
 * The desktop page puts the thread, member roster, reply topic and portal panels
 * beside the feed; on a phone there is no room for a second column, so this page
 * keeps the feed and its composer and nothing else. Reading, sending, reply mode,
 * older pages, retry and the thread URL all come from `ChannelConversation`.
 */
function MobileChannel() {
  const { t } = useTranslation('channel');
  const location = useLocation();
  const navigate = useWorkspaceAwareNavigate();
  const { channelId, threadId } = useParams<{ channelId: string; threadId?: string }>();
  // Member cards on message avatars read this directory.
  useFetchWorkspaceMembers();
  const view = { channelId: channelId ?? '', threadId: null };
  const sync = channelActions.useFetchDetail(channelId ? view : null);
  const detail = visibleChannelDetail(useChannelStore(channelSelectors.detail(view)), sync.error);

  if (!channelId) return null;

  // A direct conversation is titled by its Agent's name alone, like an IM chat.
  const direct = !!detail?.channel.agentId;
  const thread = threadId ? detail?.threads.find((entry) => entry.id === threadId) : undefined;
  const root = thread
    ? detail?.messages.find((message) => message.id === thread.rootMessageId)
    : undefined;
  const title = threadId
    ? (threadTitle(root, thread) ?? t('thread'))
    : detail?.channel.title || t('title');
  const goBack = () => {
    const action = threadId
      ? resolveChannelThreadBack(location.pathname, location.state, canGoBackInApp())
      : resolveChannelMainBack(location.pathname, canGoBackInApp());
    if (action.kind === 'history') navigate(-1);
    else navigate(action.to, { replace: true });
  };

  const openThreads = () => {
    const target = channelThreadsPath(location.pathname);
    if (!target) return;
    navigate(target, { state: channelReturnState('channel', location.key) });
  };

  const openThread = (nextThreadId: string) => {
    const target = channelThreadPath(location.pathname, nextThreadId);
    if (!target) return;
    navigate(target, { state: channelReturnState('channel', location.key) });
  };

  return (
    // The feed owns scrolling, so the shell must not add a second scroll container.
    <MobileContentLayout style={{ overflow: 'hidden', paddingBottom: 0 }}>
      <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
        <MobileChannelHeader
          archived={detail?.channel.status === 'archived' || thread?.status === 'archived'}
          leading={direct ? undefined : <Icon icon={Hash} size={ICON_SIZE.lg} />}
          title={title}
          action={
            !threadId && detail
              ? {
                  icon: MessagesSquare,
                  label: t('mobile.threads.open'),
                  onClick: openThreads,
                }
              : undefined
          }
          onBack={goBack}
        />
        {/* No side panel on a phone, so entity links fall back to their own routes. */}
        <EntityLinkHostProvider portal={false}>
          <ChannelConversation
            mobile
            channelId={channelId}
            threadId={threadId ?? null}
            onOpenThread={openThread}
          />
        </EntityLinkHostProvider>
      </Flexbox>
    </MobileContentLayout>
  );
}

/** Mirrors the desktop page: the `channel` flag decides whether Channels exist at all. */
export default function MobileChannelPage() {
  const ready = useServerConfigStore((s) => s.serverConfigInit);
  const enabled = useServerConfigStore(serverConfigSelectors.enableChannels);
  // Continue the route skeleton while the flag resolves instead of swapping to a spinner.
  if (!ready) return <RouteLoading />;
  return enabled ? <MobileChannel /> : <NotFound />;
}
