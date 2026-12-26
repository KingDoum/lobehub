'use client';

import { Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';

import { fetchChannelRunTopics } from '@/business/client/channel/channelRunTopics';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import AsyncError from '@/components/AsyncError';
import ReadOnlyConversationSkeleton from '@/components/Skeleton/Conversation/ReadOnly';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useClientDataSWR } from '@/libs/swr';

import { channelRunTopicUrl } from './channelRunTopicUrl';

/** Resolve old bookmarks against membership before redirecting, even for older runs outside the list. */
const ChannelRunTopicView = () => {
  const { t } = useTranslation('topic');
  const { aid, topicId } = useParams();
  const slug = useActiveWorkspaceSlug();
  const { data, error, isLoading, mutate } = useClientDataSWR(
    aid && topicId ? ['channelRunLink', slug, aid, topicId] : null,
    () => fetchChannelRunTopics(aid!, topicId),
  );
  if (isLoading) return <ReadOnlyConversationSkeleton />;
  if (error) return <AsyncError error={error} variant="page" onRetry={() => void mutate()} />;
  if (!aid || !data?.[0]) return <Text type="secondary">{t('channelRunTopics.unavailable')}</Text>;
  return <Navigate replace to={buildWorkspaceAwarePath(channelRunTopicUrl(aid, data[0]), slug)} />;
};
export default ChannelRunTopicView;
