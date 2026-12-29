import type { ChannelLastMessage } from '@lobechat/types';

import { threadReplyPreview } from './threadPreview';

export type ChannelPreviewAuthor =
  { kind: 'deleted' | 'self' | 'unnamedAgent' } | { kind: 'named'; name: string };

export type ChannelPreviewPlaceholder =
  | 'agentAccessRequest'
  | 'agentCard'
  | 'contactCard'
  | 'deviceRequest'
  | 'missedActivity'
  | 'question'
  | 'replyFailed'
  | 'voice';

export interface ChannelRowPreview {
  author: ChannelPreviewAuthor;
  body?: string;
  cardName?: string;
  hasAttachment: boolean;
  placeholder?: ChannelPreviewPlaceholder;
  threadTitle?: string | null;
  value?: string;
}

export const formatVoiceDuration = (durationMs: number) => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

const authorOf = (
  author: ChannelLastMessage['author'],
  currentUserId: string | undefined,
): ChannelPreviewAuthor => {
  if (author.id && author.id === currentUserId) return { kind: 'self' };
  const name = author.name?.trim();
  if (name) return { kind: 'named', name };
  if (author.type === 'agent') return { kind: 'unnamedAgent' };
  return { kind: 'deleted' };
};

const structuredPreview = (
  message: ChannelLastMessage,
): Pick<ChannelRowPreview, 'cardName' | 'placeholder' | 'value'> | undefined => {
  if (message.kind === 'voice' || message.voice) {
    return {
      placeholder: 'voice',
      value: message.voice ? formatVoiceDuration(message.voice.durationMs) : undefined,
    };
  }
  if (message.kind === 'contact' || message.card) {
    const cardName = message.card?.name?.trim() || undefined;
    return {
      cardName,
      placeholder: message.card?.type === 'agent' ? 'agentCard' : 'contactCard',
    };
  }
  if (message.kind === 'ask') return { placeholder: 'question' };
  if (message.kind === 'deviceGrant') return { placeholder: 'deviceRequest' };
  if (message.kind === 'agentAccess' || message.agentAccess) {
    return { placeholder: 'agentAccessRequest' };
  }
  if (message.kind === 'error') return { placeholder: 'replyFailed' };
  if (message.kind === 'digest') return { placeholder: 'missedActivity' };
};

export const channelRowPreview = (
  message: ChannelLastMessage,
  currentUserId?: string,
): ChannelRowPreview => {
  const structured = structuredPreview(message);
  const readable = threadReplyPreview(message.content);
  const body = structured && structured.placeholder !== 'voice' ? undefined : readable || undefined;

  return {
    author: authorOf(message.author, currentUserId),
    body,
    cardName: structured?.cardName,
    hasAttachment: !!message.attachments,
    placeholder: structured?.placeholder,
    threadTitle: message.thread ? threadReplyPreview(message.thread.title) || null : undefined,
    value: structured?.value,
  };
};
