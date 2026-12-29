import { HETERO_PERSONAL_MEMORY_TOOLS_TAG } from '@lobechat/const';

import type { AgentSession, CliTraceSession, SendPromptParams } from './heterogeneousAgentSession';

export const hasHeteroPersonalMemoryTools = (value?: string) =>
  value?.includes(HETERO_PERSONAL_MEMORY_TOOLS_TAG) ?? false;

export const createHeteroMemoryTraceSession = (dir: string, value?: string): CliTraceSession => ({
  dir,
  redactContent: hasHeteroPersonalMemoryTools(value),
  writeQueue: Promise.resolve(),
});

/** Native session ids may not be persisted from a conversation that exposed memory. */
export const hideMemorySessionId = <T extends { data?: Record<string, unknown>; type: string }>(
  event: T,
  memoryExposed: boolean,
): T => {
  if (!memoryExposed || event.type !== 'stream_start' || !event.data?.sessionId) return event;
  const { sessionId: _, ...data } = event.data;
  return { ...event, data };
};

export const sanitizeHeteroAgentBroadcast = <T>(
  channel: string,
  data: T,
  getSession: (sessionId: string) => { memoryContextMayBeExposed?: boolean } | undefined,
): T => {
  if (channel !== 'heteroAgentEvent') return data;
  const payload = data as {
    event: { data?: Record<string, unknown>; type: string };
    sessionId?: string;
  };
  const session = payload.sessionId ? getSession(payload.sessionId) : undefined;
  if (!session?.memoryContextMayBeExposed) return data;
  return {
    ...payload,
    event: hideMemorySessionId(payload.event, true),
  } as T;
};

/**
 * A native thread may retain text obtained through memory tools after the turn ends, including
 * after access is narrowed or the signed-in member changes. Never carry such a thread into a turn
 * where memory is offered, and retire a previously exposed thread when the tools are withheld.
 */
export const applyHeteroMemoryContextBoundary = (
  session: AgentSession,
  params: SendPromptParams,
) => {
  const toolsOffered = hasHeteroPersonalMemoryTools(params.systemContext);
  if (toolsOffered || session.memoryContextMayBeExposed) {
    const appServerSession = session.appServerSession;
    session.appServerSession = undefined;
    appServerSession?.close();
    session.agentSessionId = undefined;
    session.resumeSessionId = undefined;
    session.codexAppServerFallback = undefined;
    session.transcriptRebuiltForResume = undefined;
    session.copilotAcpSession = undefined;
    session.cursorAcpSession = undefined;
    session.devinAcpSession = undefined;
    session.droidAcpSession = undefined;
    session.dshSession = undefined;
    session.grokAcpSession = undefined;
    session.piRpcSession = undefined;
    session.sdkSession = undefined;
    session.traeAcpSession = undefined;
  }
  session.memoryContextMayBeExposed = toolsOffered;
};
