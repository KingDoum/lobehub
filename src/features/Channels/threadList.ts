import type { ChannelDetail, ChannelPublicThread } from '@lobechat/types';

import { threadTitle } from './threadTitle';

export interface ChannelThreadListItem {
  lastReply: ChannelPublicThread['lastReply'];
  replyCount: number | undefined;
  root?: ChannelDetail['messages'][number];
  thread: ChannelPublicThread;
  title: string;
}

/** The phone thread list deliberately skips archived threads without fetching each one. */
export const activeThreadItems = (detail: ChannelDetail): ChannelThreadListItem[] =>
  detail.threads
    .filter((thread) => thread.status !== 'archived')
    .map((thread) => {
      const root = detail.messages.find((message) => message.id === thread.rootMessageId);
      return {
        lastReply: thread.lastReply,
        replyCount: thread.replyCount,
        root,
        thread,
        title: threadTitle(root, thread) ?? '',
      };
    });

export type ThreadReplyState = 'none' | 'replies' | 'unknown';

export const threadReplyState = (replyCount: number | undefined): ThreadReplyState => {
  if (replyCount === undefined) return 'unknown';
  return replyCount > 0 ? 'replies' : 'none';
};
