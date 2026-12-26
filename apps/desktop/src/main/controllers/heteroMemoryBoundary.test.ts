import { describe, expect, it, vi } from 'vitest';

import {
  applyHeteroMemoryContextBoundary,
  createHeteroMemoryTraceSession,
  hideMemorySessionId,
} from './heteroMemoryBoundary';

const memoryContext = '<personal_memory_tools>\nUse lobehub_search\n</personal_memory_tools>';

describe('applyHeteroMemoryContextBoundary', () => {
  it('starts a fresh thread whenever personal memory is offered', () => {
    const close = vi.fn();
    const session = {
      agentSessionId: 'old-thread',
      agentType: 'codex',
      appServerSession: { close },
      codexAppServerFallback: true,
      memoryContextMayBeExposed: true,
      resumeSessionId: 'old-thread',
      transcriptRebuiltForResume: true,
    } as any;

    applyHeteroMemoryContextBoundary(session, {
      prompt: 'next',
      systemContext: memoryContext,
    } as never);

    expect(close).toHaveBeenCalledOnce();
    expect(session).toMatchObject({
      agentSessionId: undefined,
      codexAppServerFallback: undefined,
      memoryContextMayBeExposed: true,
      resumeSessionId: undefined,
      transcriptRebuiltForResume: undefined,
    });
  });

  it('retires a previously exposed thread when memory tools are narrowed or removed', () => {
    const session = {
      agentSessionId: 'memory-thread',
      agentType: 'claude-code',
      memoryContextMayBeExposed: true,
      resumeSessionId: 'memory-thread',
      sdkSession: { close: vi.fn() },
    } as any;

    applyHeteroMemoryContextBoundary(session, { prompt: 'next' } as never);

    expect(session).toMatchObject({
      agentSessionId: undefined,
      memoryContextMayBeExposed: false,
      resumeSessionId: undefined,
      sdkSession: undefined,
    });
  });

  it('marks trace sessions for content suppression when unique memory text is in the turn', () => {
    const secret = 'SYNTHETIC_MEMORY_b05542c3-3c69-42c2-9ae8-b7df10914be5';
    const trace = createHeteroMemoryTraceSession('/tmp/trace', `${memoryContext}\n${secret}`);

    expect(trace.redactContent).toBe(true);
    expect(JSON.stringify(trace)).not.toContain(secret);
  });

  it('prevents a memory-exposed stream start from persisting its native session id', () => {
    const event = {
      data: { messageId: 'msg_1', sessionId: 'native-thread' },
      type: 'stream_start',
    };

    expect(hideMemorySessionId(event, true)).toEqual({
      data: { messageId: 'msg_1' },
      type: 'stream_start',
    });
    expect(hideMemorySessionId(event, false)).toBe(event);
  });
});
