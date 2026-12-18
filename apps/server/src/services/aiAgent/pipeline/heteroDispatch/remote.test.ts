import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  failHeteroDispatch: vi.fn(),
  publishAgentRuntimeInit: vi.fn(),
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ publishAgentRuntimeInit: mocks.publishAgentRuntimeInit }),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeToolCall: mocks.executeToolCall },
}));
vi.mock('./utils', () => ({ failHeteroDispatch: mocks.failHeteroDispatch }));

const { dispatchToPlatformDevice } = await import('./remote');

const deps = {
  db: {},
  userId: 'user_1',
  workspaceId: undefined,
} as never;
const run = {
  agentId: 'agt_1',
  assistantMessageId: 'asst_1',
  operationId: 'op_1',
  topicId: 'tpc_1',
  userMessageId: 'msg_1',
};
const params = {
  agentConfig: {},
  canUseDevice: true,
  deviceAccessReason: 'owner',
  heteroType: 'openclaw',
  persistOperationMetadata: async () => true,
  prompt: 'hello',
  remoteDeviceId: 'dev_1',
  remoteDeviceUserId: 'user_1',
};

describe('dispatchToPlatformDevice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.failHeteroDispatch.mockResolvedValue({ success: false });
  });

  it('stops before opening the stream or contacting the device when metadata was not persisted', async () => {
    const result = await dispatchToPlatformDevice(deps, run, {
      ...params,
      persistOperationMetadata: async () => false,
    } as never);

    expect(result).toEqual({ success: false });
    expect(mocks.publishAgentRuntimeInit).not.toHaveBeenCalled();
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });
});
