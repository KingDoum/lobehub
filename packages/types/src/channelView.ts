import type { ChannelAgentAccessCard } from './agentAccess';
import type {
  ChannelJobBlockCode,
  ChannelJobRecovery,
  ChannelJobStatus,
  ChannelLastMessage,
  ChannelListItem,
  ChannelMemberActorType,
  ChannelMessageMetadata,
  ChannelMessagePostedFor,
  ChannelMessageRoutingStatus,
  ChannelMessageVia,
  ChannelProjectTask,
  ChannelPublicMessageReceipt,
  ChannelReplyErrorRef,
  ChannelRoundtableState,
  ChannelThreadStatus,
} from './channel';
import type { ChannelAsk, ChannelMessageKind } from './channelAsk';
import type { ChannelPublicMember } from './channelMember';
import type {
  ChannelConnectorRequest,
  ChannelDeviceGrantCard,
  ChannelMessageSurface,
} from './channelMessageCard';
import type { ChannelMessageVoice } from './channelVoice';
import type { ContactCard, ContactUserProfile } from './contact';
import type { UIChatMessage } from './message/ui/chat';
import type { WorkSummaryItem } from './work';

export interface ChannelPublicMessage {
  /** An Agent's card asking its owner (the reader) to let someone use it, with its status. */
  agentAccess?: ChannelAgentAccessCard | null;
  agentId: string | null;
  /** An Agent's question with options, on an `ask` message; null otherwise. */
  ask?: ChannelAsk | null;
  author: {
    avatar: string | null;
    id: string | null;
    name: string | null;
    type: ChannelMemberActorType;
  };
  /** A person or an Agent shared as a contact card; the content holds its text fallback. */
  card?: ContactCard | null;
  /** An Agent asking the reader to connect a connector it needs; see {@link ChannelConnectorRequest}. */
  connector?: ChannelConnectorRequest | null;
  content: string;
  createdAt: Date;
  /**
   * Set once the message was deleted. Its row stays as a tombstone, without text, mentions or
   * attachments, so Threads, replies and jobs that point at it still resolve.
   */
  deletedAt?: Date | null;
  /** An Agent's request card for the reader's private device, with the grant's current status. */
  deviceGrant?: ChannelDeviceGrantCard | null;
  /** Set once the author has edited the text; shown as "(edited)". */
  editedAt?: Date | null;
  fileIds: string[];
  id: string;
  /** What the message is; its payload, if any, is in the field named after it. */
  kind?: ChannelMessageKind;
  mentions: string[];
  /** The visitor a shared Agent posted this for, in a Channel they are not in; null otherwise. */
  postedFor?: ChannelMessagePostedFor | null;
  /**
   * Another Channel's reply this request brings back to the relaying Agent, or on an Agent's
   * report, the conversation between Agents it reports from; null otherwise.
   */
  receipt?: ChannelPublicMessageReceipt | null;
  recipientMemberIds: string[];
  /** Set while this Agent message is the card of a failed reply; null otherwise. */
  replyError?: ChannelReplyErrorRef | null;
  /** Bounded public quote, including when its original is outside the loaded page. */
  replyTo?: Pick<
    ChannelPublicMessage,
    'id' | 'author' | 'content' | 'deletedAt' | 'sequence' | 'threadId'
  > | null;
  replyToId: string | null;
  /** The roundtable request or conclusion this message belongs to; null on ordinary messages. */
  roundtable?: ChannelMessageMetadata['roundtable'] | null;
  routingStatus: ChannelMessageRoutingStatus;
  sequence: number;
  /** The Agent topic behind a reply, only when the viewer ran it (owns that topic). */
  sourceTopicId?: string | null;
  sourceTopicTitle?: string | null;
  /** Cards the Agent drew in this reply (A2UI), in the order it drew them. Empty on requests. */
  surfaces?: ChannelMessageSurface[];
  /** With `surfaces`: how much of `content` is the reply's own text; the rest is their text form. */
  surfacesBodyLength?: number;
  threadId: string | null;
  userId: string | null;
  /** The Agent that relayed this request (or answered it, on a receipt); null otherwise. */
  via?: (ChannelMessageVia & { avatar: string | null }) | null;
  /**
   * A voice message's recording details (`metadata.voice`); the audio is its one file and
   * `content` the transcript. Null for any other message and once the message is deleted.
   */
  voice?: ChannelMessageVoice | null;
  /**
   * Works a reply's run touched, as the conversation's work summaries. Every member gets the
   * external ones, without the ids that link them to the requester's Work, topic and run. A shared
   * Agent's visitor also gets the internal Works of their own runs (collections, files, ...), with
   * the Agent owner's identity and spend removed. Empty on requests.
   */
  works?: WorkSummaryItem[];
}

export interface ChannelPublicJob {
  blockedCode: ChannelJobBlockCode | null;
  /** Server-computed for the requester or an admin: may continue, stop, or escalate recovery. */
  canManageRecovery?: boolean;
  /** Server-computed for the current member: its requester or an admin. */
  canStop: boolean;
  /**
   * The device the reply runs on, waits for or failed to reach, when known: the claimed
   * device, a failed dispatch's route, or the Agent's own bound device.
   */
  deviceId?: string | null;
  /** Failure diagnostic only. */
  errorMessage: string | null;
  /** Category of a failure (a `ChatErrorType`), for a localized explanation. */
  errorType?: string | null;
  id: string;
  memberId: string;
  messageId: string;
  /** The acknowledgement the reply posted before its run, so its outcome can show under it. */
  openingMessageId?: string | null;
  publicationRevoked: boolean;
  /** Bounded automatic recovery state, absent for replies that never entered recovery. */
  recovery?: ChannelJobRecovery | null;
  /**
   * The request a reply still at work answers, as a bounded quote: who asked and what. Only on
   * queued and running replies; null when that message is gone, absent from older servers.
   */
  request?: Pick<
    ChannelPublicMessage,
    'id' | 'author' | 'content' | 'deletedAt' | 'sequence' | 'threadId'
  > | null;
  status: ChannelJobStatus;
  threadId: string | null;
  /**
   * The Agent topic the reply runs in, present only for the viewer who owns it (as
   * `sourceTopicId` on replies), so they can follow a reply still at work.
   */
  topicId?: string;
  /** That topic's title, under the same rule as `topicId`; null while the topic is unnamed. */
  topicTitle?: string | null;
  /** Git branch of the worktree the run works in, instead of the member's own directory. */
  worktreeBranch?: string | null;
  writerHeld: boolean;
}

/** A pending reply in the fields its status is derived from. */
export type ChannelReplyJob = Pick<
  ChannelPublicJob,
  'blockedCode' | 'id' | 'memberId' | 'publicationRevoked' | 'status' | 'threadId' | 'writerHeld'
>;

export interface ChannelPublicThread {
  followerMemberIds: string[];
  id: string;
  /**
   * When the newest reply worth reporting as unread was posted: an Agent's acknowledgement before
   * its run is not, so it does not mark the thread unread while its preview still shows. Null when
   * the thread holds only acknowledgements; present under the same conditions as `lastReply`.
   */
  lastNewsAt?: Date | null;
  /**
   * The newest reply, for threads whose root is on the loaded main-timeline page. Absent in
   * thread views and in views cached before summaries existed.
   */
  lastReply?: Pick<ChannelPublicMessage, 'author' | 'content' | 'createdAt' | 'id'> | null;
  projectKey?: string;
  projectTask?: ChannelProjectTask;
  /** Replies in the thread, under the same conditions as `lastReply`. */
  replyCount?: number;
  rootMessageId: string;
  rootSequence: number;
  /** Server-owned multi-Agent discussion state, when this Thread is a roundtable. */
  roundtable?: ChannelRoundtableState | null;
  status: ChannelThreadStatus;
  /** Name an Agent gave the Thread when it moved its reply there; otherwise the root names it. */
  title?: string;
}

export interface ChannelDetail {
  attachments: Array<{ fileType: string; id: string; name: string; size: number; url: string }>;
  channel: ChannelListItem;
  hasMore: boolean;
  /**
   * The view's jobs. A main-timeline view also carries its threads' jobs still at work (queued,
   * running, or holding the writer); filter by `threadId` for one conversation's own.
   */
  jobs: ChannelPublicJob[];
  /** False while the caller reads an open project Channel without being a member; sending joins. */
  joined?: boolean;
  members: ChannelPublicMember[];
  messages: ChannelPublicMessage[];
  /**
   * True while a shared Agent's owner reads a visitor's conversation with it: the same view, with
   * no composer and no message actions.
   */
  readOnly?: boolean;
  rootMessage: ChannelPublicMessage | null;
  /**
   * The person who owns the shared Agent of a `sharedAgent` conversation: the contact card a
   * refused reply offers the visitor. Null or absent otherwise.
   */
  sharedAgentOwner?: ContactUserProfile | null;
  threads: ChannelPublicThread[];
}

/**
 * A visitor's direct conversation with a shared Agent, as its owner lists them when the share
 * lets the owner read visitor conversations.
 */
export interface ShareVisitorConversation {
  createdAt: Date;
  /** The visitor's Channel. */
  id: string;
  lastMessage: ChannelLastMessage | null;
  /** USD cost of every run in the conversation, from its run topics. */
  totalCost: number;
  totalTokens: number;
  updatedAt: Date;
  visitor: ShareVisitorIdentity;
}

/** A share visitor as the shared Agent's owner sees them. */
export interface ShareVisitorIdentity {
  avatar: string | null;
  id: string;
  name: string | null;
}

/**
 * One run topic of a visitor's conversation with a shared Agent. A visitor's conversation spans
 * several: a new one starts after a long pause or when the Agent's configuration changes.
 */
export interface ShareVisitorTopic {
  createdAt: Date;
  id: string;
  /**
   * The start of the visitor's first message. Run topics get no generated title, so this is what
   * names one when `title` is empty.
   */
  preview: string | null;
  title: string | null;
  /** USD cost of the topic's runs. */
  totalCost: number;
  totalTokens: number;
  updatedAt: Date;
}

/** A visitor's run topic with its transcript, read-only for the shared Agent's owner. */
export interface ShareVisitorTopicDetail {
  /** Visitor turns carry the visitor as their sender. */
  messages: UIChatMessage[];
  topic: ShareVisitorTopic & { agentId: string; visitor: ShareVisitorIdentity };
}

/** A visitor's run topics with a shared Agent, newest first, for its owner's sidebar. */
export interface ShareVisitorTopicGroup {
  topics: ShareVisitorTopic[];
  visitor: ShareVisitorIdentity;
}

/** One attachment of a favorited message as it was when saved. The file itself may be gone since. */
export interface ChannelMessageFavoriteAttachment {
  fileType: string;
  /** Picture height in pixels as uploaded; null when unknown. */
  height: number | null;
  id: string;
  name: string;
  size: number;
  thumbhash: string | null;
  width: number | null;
}

/**
 * What a favorited Channel message looked like when it was saved
 * (`channel_message_favorites.snapshot`): enough to render it without reading the Channel, which
 * the person may have left and which, like the message, may be deleted since.
 */
export interface ChannelMessageFavoriteSnapshot {
  attachments: ChannelMessageFavoriteAttachment[];
  /** The author as the Channel named them then (its nickname chain), with their avatar. */
  author: {
    avatar: string | null;
    id: string | null;
    name: string | null;
    type: 'agent' | 'user';
  };
  /**
   * The Channel then. A direct conversation's `title` is whatever its opener stored, so name one
   * by `agentId` (with an Agent) or `peerUserId` (the other person, relative to whoever saved it).
   */
  channel: { agentId: string | null; id: string; peerUserId: string | null; title: string };
  content: string;
  /** When the message was sent, ISO 8601. */
  createdAt: string;
  kind: ChannelMessageKind;
  /**
   * The message's metadata (cards, surfaces, voice, ...) as `channel.detail` returned it to
   * readers then; read it the way that message's `metadata` is read.
   */
  metadata: Record<string, unknown>;
  sequence: number;
  threadId: string | null;
}
