import { settleDecisionBrief } from '@/database/repositories/channel/decisions';
import type { BriefItem } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

export interface OnBriefResolvedParams {
  action?: string;
  /** The brief as the resolve wrote it, `metadata` included. */
  brief: BriefItem;
  comment?: string;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Follow-up for a brief the user just resolved through `BriefService.resolve`,
 * called after the write, whichever surface answered it (the inbox, a task
 * page, a mobile client). A brief raised somewhere else can carry its answer
 * back there.
 */
export async function onBriefResolved({
  db,
  brief,
  userId,
  workspaceId,
}: OnBriefResolvedParams): Promise<void> {
  if (brief.userId !== userId || brief.workspaceId !== (workspaceId ?? null)) return;
  const channelId = await settleDecisionBrief(db, brief);
  if (channelId) {
    const { notifyChannel } = await import('@/server/services/channel/notify');
    await notifyChannel(db, channelId);
  }
}
