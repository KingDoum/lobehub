import { channelActions } from '@/store/channel';

/**
 * Opens the caller's direct conversation with an Agent and sends `content` there.
 *
 * Fork note: upstream replaced this with a default that never opens anything
 * (lobehub/lobehub#24256); this build restores the behaviour of the removed OSS client.
 */
export const openDirectAndSend = async (
  agentId: string,
  content: string,
): Promise<string | undefined> => {
  const channelId = await channelActions.openDirect(agentId);
  if (!channelId) return undefined;

  await channelActions.send({
    channelId,
    content,
    mentions: [],
    requestKey: crypto.randomUUID(),
  });

  return channelId;
};
