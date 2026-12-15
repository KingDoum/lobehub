'use client';

import { cssVar, Flexbox, Tag, Text } from '@lobehub/ui';
import { Hash } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import NotFound from '@/components/404';
import MobileContentLayout from '@/components/server/MobileNavLayout';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { EntityLinkHostProvider } from '@/features/EntityLink/host';
import NavHeader from '@/features/NavHeader';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { visibleChannelDetail } from './channelAccess';
import { ChannelConversation } from './ChannelConversation';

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
  const { channelId, threadId } = useParams<{ channelId: string; threadId?: string }>();
  // Member cards on message avatars read this directory.
  useFetchWorkspaceMembers();
  const view = { channelId: channelId ?? '', threadId: null };
  const sync = channelActions.useFetchDetail(channelId ? view : null);
  const detail = visibleChannelDetail(useChannelStore(channelSelectors.detail(view)), sync.error);

  if (!channelId) return null;

  // A direct conversation is titled by its Agent's name alone, like an IM chat.
  const direct = !!detail?.channel.agentId;

  return (
    // The feed owns scrolling, so the shell must not add a second scroll container.
    <MobileContentLayout style={{ overflow: 'hidden', paddingBottom: 0 }}>
      <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
        <NavHeader
          left={
            <Flexbox horizontal align="center" gap={8}>
              {!direct && <Hash color={cssVar.colorTextDescription} size={16} />}
              <Text ellipsis weight={500}>
                {detail?.channel.title || t('title')}
              </Text>
              {detail?.channel.status === 'archived' && <Tag size={'small'}>{t('archived')}</Tag>}
            </Flexbox>
          }
          // A Channel paints no sidebar; there is no left panel to toggle.
          showTogglePanelButton={false}
        />
        {/* No side panel on a phone, so entity links fall back to their own routes. */}
        <EntityLinkHostProvider portal={false}>
          <ChannelConversation channelId={channelId} threadId={threadId ?? null} />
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
