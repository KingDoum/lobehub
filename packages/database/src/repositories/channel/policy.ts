import type { ChannelItem } from '../../schemas';

/**
 * The one place that answers "what are this Channel's collaboration settings?".
 *
 * Precedence is Channel `metadata` → server environment → code default, so a deployment can
 * raise the default for every ordinary group Channel once (`CHANNEL_*`) while a single Channel
 * still overrides it. An explicit `false` in metadata always wins over a global `true`, and an
 * invalid or out-of-range value falls back instead of half-applying. Nothing here rewrites
 * historical Channel rows: the policy is resolved on read.
 *
 * Private conversations, Channels that belong to a project and one-Agent Channels keep the
 * upstream behaviour: they never take part in discussion tracking or invitations.
 */

/** Hops when neither metadata nor environment budgets them (upstream default). */
export const DEFAULT_MENTION_HOPS = 3;
/** The lowest hop budget a Channel may set: one hand-off still works. */
export const MIN_MENTION_HOPS = 1;
/** The highest hop budget a Channel may set, so a typo cannot unbound a loop. */
export const MAX_MENTION_HOPS_CEILING = 50;
export const DEFAULT_DISCUSSION_MINUTES = 30;
export const MIN_DISCUSSION_MINUTES = 30;
export const MAX_DISCUSSION_MINUTES_CEILING = 240;
export const DEFAULT_DISCUSSION_TASKS = 40;
export const MIN_DISCUSSION_TASKS = 40;
export const MAX_DISCUSSION_TASKS_CEILING = 200;

/** The server environment layer, already parsed. Absent keys mean "not configured". */
export interface ChannelPolicyEnv {
  coordinatorAgentId?: string;
  handoffDetection?: boolean;
  mainFirst?: boolean;
  maxDiscussionMinutes?: number;
  maxDiscussionTasks?: number;
  maxMentionHops?: number;
  stopRepeatedQuestions?: boolean;
}

/** Where a resolved value came from, so tests and audits can tell the layers apart. */
export type ChannelPolicySource = 'channel' | 'default' | 'env';

export interface ChannelCollaborationPolicy {
  /** The Channel's coordinator Agent; only effective for a Channel it already belongs to. */
  coordinatorAgentId?: string;
  /** Set when the Channel row explicitly switched dynamic invitations off. */
  coordinatorDisabled: boolean;
  /** Whether the Channel takes part in multi-Agent discussion tracking at all. */
  discussionEnabled: boolean;
  /** Detect a reply that answers an Agent's question without naming it, and wake that Agent. */
  handoffDetection: boolean;
  mainFirst: boolean;
  maxDiscussionMinutes: number;
  maxDiscussionTasks: number;
  maxMentionHops: number;
  sources: {
    coordinator: ChannelPolicySource;
    handoffDetection: ChannelPolicySource;
    mainFirst: ChannelPolicySource;
    maxDiscussionMinutes: ChannelPolicySource;
    maxDiscussionTasks: ChannelPolicySource;
    maxMentionHops: ChannelPolicySource;
    stopRepeatedQuestions: ChannelPolicySource;
  };
  stopRepeatedQuestions: boolean;
}

const flag = (value: string | undefined) => {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'on', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return undefined;
};

const integer = (value: string | undefined) => {
  if (!value?.trim()) return undefined;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

/**
 * Global defaults are validated strictly: a typo such as `999` must fall back to the safe
 * default instead of silently becoming the maximum budget. Channel metadata keeps its historical
 * tolerance (see `bounded`), because existing Channels may legitimately run a smaller budget.
 */
const ranged = (value: string | undefined, min: number, max: number) => {
  const parsed = integer(value);
  return parsed !== undefined && parsed >= min && parsed <= max ? parsed : undefined;
};

/**
 * Read the environment layer directly: `packages/database` must not depend on the app's env
 * package, and these are process-wide settings rather than per-request config.
 */
export const channelPolicyEnv = (
  source: Record<string, string | undefined> = process.env,
): ChannelPolicyEnv => ({
  coordinatorAgentId: source.CHANNEL_DEFAULT_COORDINATOR_AGENT_ID?.trim() || undefined,
  handoffDetection: flag(source.CHANNEL_HANDOFF_DETECTION),
  mainFirst: flag(source.CHANNEL_MAIN_FIRST),
  maxDiscussionMinutes: ranged(
    source.CHANNEL_MAX_DISCUSSION_MINUTES,
    MIN_DISCUSSION_MINUTES,
    MAX_DISCUSSION_MINUTES_CEILING,
  ),
  maxDiscussionTasks: ranged(
    source.CHANNEL_MAX_DISCUSSION_TASKS,
    MIN_DISCUSSION_TASKS,
    MAX_DISCUSSION_TASKS_CEILING,
  ),
  maxMentionHops: ranged(
    source.CHANNEL_MAX_MENTION_HOPS,
    MIN_MENTION_HOPS,
    MAX_MENTION_HOPS_CEILING,
  ),
  stopRepeatedQuestions: flag(source.CHANNEL_STOP_REPEATED_QUESTIONS),
});

type Metadata = ChannelItem['metadata'] | undefined;

/**
 * What the policy needs from a Channel row. Structural on purpose: callers that only hold
 * metadata (a pure resolver, a test) do not have to fabricate the rest of the row.
 */
export interface ChannelPolicySubject {
  agentId?: string | null;
  agentPairKey?: string | null;
  metadata?: Metadata;
  peerUserId?: string | null;
  projectId?: string | null;
}

const metadataNumber = (metadata: Metadata, key: string) => {
  const value = metadata?.[key];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
};

const metadataBoolean = (metadata: Metadata, key: string) => {
  const value = metadata?.[key];
  return typeof value === 'boolean' ? value : undefined;
};

/** A Channel-owned positive number wins; anything else falls through to the environment. */
const setting = (metadata: Metadata, key: string, envValue: number | undefined) => {
  const owned = metadataNumber(metadata, key);
  if (owned !== undefined) return { source: 'channel' as const, value: owned };
  if (envValue !== undefined) return { source: 'env' as const, value: envValue };
  return { source: 'default' as const, value: undefined };
};

/** A lower ceiling only: an existing Channel keeps a value below the suggested floor. */
const bounded = (value: number | undefined, fallback: number, ceiling: number) =>
  value !== undefined && value > 0 ? Math.min(value, ceiling) : fallback;

const booleanSetting = (
  metadata: Metadata,
  key: string,
  envValue: boolean | undefined,
  fallback: boolean,
) => {
  const owned = metadataBoolean(metadata, key);
  if (owned !== undefined) return { source: 'channel' as const, value: owned };
  if (envValue !== undefined) return { source: 'env' as const, value: envValue };
  return { source: 'default' as const, value: fallback };
};

/**
 * A coordinator from metadata wins even when it is not a member: upstream lets the Channel owner
 * designate one, and the invite check refuses the work rather than this resolver changing it.
 * A coordinator from the environment only applies to a Channel the Agent already belongs to,
 * which the caller checks against the member rows. `null`/`''` in metadata switches invitations
 * off for that Channel.
 */
const coordinator = (metadata: Metadata, envValue: string | undefined) => {
  if (metadata && 'inviterAgentId' in metadata) {
    const value = metadata.inviterAgentId;
    if (typeof value === 'string' && value.trim())
      return { agentId: value.trim(), disabled: false, source: 'channel' as const };
    if (value === null || value === '')
      return { agentId: undefined, disabled: true, source: 'channel' as const };
  }
  if (envValue) return { agentId: envValue, disabled: false, source: 'env' as const };
  return { agentId: undefined, disabled: false, source: 'default' as const };
};

/** Private, project and one-Agent Channels keep the upstream behaviour: no collaboration policy. */
export const excludedFromCollaboration = (channel: ChannelPolicySubject) =>
  !!channel.agentPairKey || !!channel.agentId || !!channel.peerUserId || !!channel.projectId;

export const channelCollaborationPolicy = (
  channel: ChannelPolicySubject,
  env: ChannelPolicyEnv = channelPolicyEnv(),
): ChannelCollaborationPolicy => {
  const metadata = channel.metadata;
  const excluded = excludedFromCollaboration(channel);
  // A private, project or one-Agent Channel keeps upstream behaviour: the deployment-wide layer
  // never reaches it, so `CHANNEL_MAIN_FIRST` cannot change a Channel it was not meant for.
  const layer = excluded ? {} : env;
  const hops = setting(metadata, 'maxMentionHops', layer.maxMentionHops);
  const minutes = setting(metadata, 'maxDiscussionMinutes', layer.maxDiscussionMinutes);
  const tasks = setting(metadata, 'maxDiscussionTasks', layer.maxDiscussionTasks);
  const mainFirst = booleanSetting(metadata, 'mainFirst', layer.mainFirst, false);
  const stopRepeatedQuestions = booleanSetting(
    metadata,
    'stopRepeatedQuestions',
    layer.stopRepeatedQuestions,
    false,
  );
  const handoffDetection = booleanSetting(
    metadata,
    'handoffDetection',
    layer.handoffDetection,
    false,
  );
  const coordinatorSetting = coordinator(metadata, layer.coordinatorAgentId);
  const maxMentionHops =
    hops.value === undefined
      ? DEFAULT_MENTION_HOPS
      : Math.min(Math.max(hops.value, MIN_MENTION_HOPS), MAX_MENTION_HOPS_CEILING);
  const maxDiscussionMinutes = bounded(
    minutes.value,
    DEFAULT_DISCUSSION_MINUTES,
    MAX_DISCUSSION_MINUTES_CEILING,
  );
  const maxDiscussionTasks = bounded(
    tasks.value,
    DEFAULT_DISCUSSION_TASKS,
    MAX_DISCUSSION_TASKS_CEILING,
  );

  return {
    coordinatorAgentId: coordinatorSetting.agentId,
    coordinatorDisabled: coordinatorSetting.disabled,
    // Writing any budget (or `stopRepeatedQuestions: true`) turns tracking on, as before: one
    // Channel-level switch instead of a second enable flag that could disagree with it.
    discussionEnabled:
      !excluded &&
      (hops.value !== undefined ||
        (minutes.value !== undefined && minutes.value > 0) ||
        (tasks.value !== undefined && tasks.value > 0) ||
        stopRepeatedQuestions.value === true),
    handoffDetection: excluded ? false : handoffDetection.value,
    mainFirst: mainFirst.value,
    maxDiscussionMinutes,
    maxDiscussionTasks,
    maxMentionHops,
    sources: {
      coordinator: coordinatorSetting.source,
      handoffDetection: handoffDetection.source,
      mainFirst: mainFirst.source,
      maxDiscussionMinutes: minutes.source,
      maxDiscussionTasks: tasks.source,
      maxMentionHops: hops.source,
      stopRepeatedQuestions: stopRepeatedQuestions.source,
    },
    stopRepeatedQuestions: stopRepeatedQuestions.value,
  };
};

/**
 * The hop budget a reply may use. A run outside discussion tracking (a Thread, a private
 * conversation, a project Channel) keeps the upstream default so nothing new is enforced there.
 */
export const mentionHopLimit = (
  channel: ChannelPolicySubject,
  { tracking }: { tracking: boolean },
  env?: ChannelPolicyEnv,
) => (tracking ? channelCollaborationPolicy(channel, env).maxMentionHops : DEFAULT_MENTION_HOPS);
