export const DESKTOP_PET_STATUS_VERSION = 1 as const;

export type DesktopPetActivity = 'idle' | 'running' | 'waitingForHuman' | 'failed' | 'completed';

export type DesktopPetStatusActivity = Exclude<DesktopPetActivity, 'idle' | 'completed'>;

export type DesktopPetReason =
  | 'budget'
  | 'reviewing'
  | 'reworking'
  | 'approvalPending'
  | 'completed'
  | 'operationAbandoned'
  | 'operationError'
  | 'waitingForClient'
  | 'waitingForTool';

export type DesktopPetStatusReason = Exclude<DesktopPetReason, 'completed'>;

/**
 * Identifies which lifecycle clock produced `since`. The pet must not compare
 * an operation heartbeat with an approval creation time as if they were the
 * same kind of duration.
 */
export type DesktopPetTimeSource =
  | 'interventionCreatedAt'
  | 'operationCompletedAt'
  | 'operationCreatedAt'
  | 'operationStartedAt'
  | 'operationUpdatedAt';

/**
 * One live or failed candidate for an anonymous topic. Multiple candidates can
 * belong to one topic, for example a renewed run beside an older approval.
 * Names are absent unless the caller explicitly opts in.
 */
export interface DesktopPetStatusItem {
  activity: DesktopPetStatusActivity;
  agentId: string;
  /** Agent display name. Omitted unless `includeAgentName` was explicitly true. */
  agentName?: string | null;
  operationId: string;
  reason: DesktopPetStatusReason | null;
  since: Date;
  sinceSource: DesktopPetTimeSource;
  topicId: string;
  /** Sanitized and length-limited title. Omitted unless explicitly authorized. */
  topicTitle?: string | null;
}

export interface DesktopPetChild {
  agentName?: string | null;
  depth: number;
  id: string;
}
export interface DesktopPetChannel {
  agentName?: string | null;
  channelId: string;
  children?: DesktopPetChild[];
  id: string;
  projectId: string | null;
  threadId: string | null;
  title?: string | null;
}

export interface DesktopPetTopicStatus {
  children?: DesktopPetChild[];
  item: DesktopPetStatusItem;
  topicId: string;
}

/**
 * A short-lived, independent completion event. Completion does not displace a
 * visible approval, failure or live run and clients use `completionId` to
 * announce it at most once.
 */
export interface DesktopPetCompletedItem extends Omit<
  DesktopPetStatusItem,
  'activity' | 'reason' | 'sinceSource'
> {
  activity: 'completed';
  completionId: string;
  reason: 'completed';
  sinceSource: 'operationCompletedAt' | 'operationUpdatedAt';
}

export interface DesktopPetSummary {
  autonomy?: { agents: number; waiting: number; reworks: number };
  /** Distinct active agents, counted separately from personal topics. */
  channelRunning?: number;
  failed: number;
  running: number;
  waitingForHuman: number;
}

/**
 * Personal desktop-pet snapshot. `topics` is capped by the server after the
 * complete candidate set is classified and counted. `recentDone` has its own
 * cap because completions never compete with the primary state for a slot.
 */
export interface DesktopPetStatus {
  activity: DesktopPetActivity;
  channelAgentNames?: string[];
  channels?: DesktopPetChannel[];
  generatedAt: Date;
  recentDone: DesktopPetCompletedItem[];
  summary: DesktopPetSummary;
  topics: DesktopPetTopicStatus[];
  totalTopics: number;
  truncated: boolean;
  version: typeof DESKTOP_PET_STATUS_VERSION;
  /** Counts before detail limits. An agent can reply in multiple channels. */
  work?: { agents: number; channels: number; replies: number; children: number };
}
