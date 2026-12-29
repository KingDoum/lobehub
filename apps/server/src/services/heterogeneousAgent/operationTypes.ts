import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import {
  type LocalHeterogeneousAgentType,
  type LocalRuntimeHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type { HeteroResyncChannel } from '@lobechat/heterogeneous-agents/textSnapshot';

import type { HeteroIngestRejectionReason } from '@/database/models/agentOperation';

/** Producers that stream through `heteroIngest`: local CLIs and bundled runtimes. */
export type HeterogeneousAgentType =
  LocalHeterogeneousAgentType | LocalRuntimeHeterogeneousAgentType;

/**
 * - `cancelled`: an intermediate stop signal; a terminal callback follows.
 * - `interrupted`: the agent stopped its own turn (Claude Code after the user
 *   rejects a tool approval). Terminal like `success`/`error`, but neither a
 *   delivery nor a failure: no error, works, or queued follow-up.
 */
export type HeterogeneousFinishResult = 'success' | 'error' | 'cancelled' | 'interrupted';

export interface HeterogeneousIngestParams {
  agentType: HeterogeneousAgentType;
  /** Forwarded from the sandbox LOBEHUB_ASSISTANT_MESSAGE_ID env var.
   * Passed through to the persistence handler so loadOrCreateState can skip
   * the topic.metadata DB read on cold Lambda instances. */
  assistantMessageId?: string;
  events: AgentStreamEvent[];
  operationId: string;
  topicId: string;
}

/**
 * Outcome of one ingest batch, reported back to the producer.
 *
 * A refused batch is NOT an error the producer should retry — the operation it
 * belongs to is over as far as the server is concerned, and every later batch
 * will be refused too. It IS, however, a failure of the run: the producer's
 * output is not being persisted, so it must stop pushing and finish as failed
 * rather than exit 0 on an empty turn.
 */
export interface HeterogeneousIngestResult {
  accepted: boolean;
  /**
   * Features this server applies to what it ingests, sent on an accepted batch.
   * The CLI and the server deploy independently, so the CLI starts using a newer
   * wire format (`text-splice`) only after seeing it here; an older server omits
   * the field and keeps receiving the format it understands.
   */
  capabilities?: string[];
  reason?: HeteroIngestRejectionReason;
  /**
   * The server applied NOTHING from this batch (no persist, publish or trace
   * append): a `splice` of these channels would start beyond the text it holds
   * (a cold replica whose stored copy lags the producer). The producer resends
   * the same batch with every splice of these channels sent whole (`replace`).
   * Omitted when empty.
   */
  resyncSnapshots?: HeteroResyncChannel[];
}

export interface HeterogeneousFinishParams {
  agentType: HeterogeneousAgentType;
  /** Initial assistant placeholder supplied by the producer. This remains
   * usable when gateway completion wins the race and clears runningOperation
   * before the CLI's terminal callback reaches the server. */
  assistantMessageId?: string;
  /**
   * CLI-reported failure. `body`, when present, is the structured status-guide
   * error (`agentType` + `code` + details) persisted verbatim as the
   * `ChatMessageError.body`.
   */
  error?: { body?: Record<string, unknown>; message: string; type: string };
  operationId: string;
  result: HeterogeneousFinishResult;
  /** True only when the producer proved the requested native session unusable. */
  resumeSessionInvalidated?: boolean;
  /**
   * Native CLI session id (e.g. CC's per-cwd session). Used in phase 2c to
   * persist on `topic.metadata` so a subsequent `lh hetero exec` run can
   * resume context.
   */
  sessionId?: string;
  topicId: string;
}
