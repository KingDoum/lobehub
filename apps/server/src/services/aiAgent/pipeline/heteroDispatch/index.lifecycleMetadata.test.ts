import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

const mocks = vi.hoisted(() => ({
  completeOperation: vi.fn(),
  createOperationMetadata: vi.fn(),
  dispatchAgentRun: vi.fn(),
  executeToolCall: vi.fn(),
  lifecycleMergeMetadata: vi.fn(),
  mergeOperationMetadata: vi.fn(),
  finalizeHeteroDispatchError: vi.fn(),
  planDeviceRouting: vi.fn(),
  poolSchedule: vi.fn(),
  publishAgentRuntimeInit: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  recordStart: vi.fn(),
  waitForVerifyPlan: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  resolveSandboxSessionConfig: vi.fn(),
  scheduleTimedOutDispatchConfirmation: vi.fn(),
  selectCodexDeviceDispatch: vi.fn(),
  signHeteroOperationJWT: vi.fn(),
  signUserJWT: vi.fn(),
  spawnHeteroSandbox: vi.fn(),
}));

vi.mock('@/server/services/agentRuntime/CompletionLifecycle', () => ({
  CompletionLifecycle: vi.fn().mockImplementation(function () {
    return {
      completeOperation: mocks.completeOperation,
      mergeMetadata: mocks.lifecycleMergeMetadata,
      recordStart: mocks.recordStart,
      waitForVerifyPlan: mocks.waitForVerifyPlan,
    };
  }),
}));

vi.mock('@/server/services/agentRuntime/hooks', () => ({
  hookDispatcher: {
    canDeliver: vi.fn().mockReturnValue(false),
    getSerializedHooks: vi.fn().mockReturnValue([]),
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn().mockImplementation(function () {
    return {
      getHeterogeneousResumeSessionId: vi.fn().mockResolvedValue(undefined),
      getThreadResumeSessionId: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: mocks.signHeteroOperationJWT,
  signUserJWT: mocks.signUserJWT,
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mocks.mergeOperationMetadata;
  },
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ createOperationMetadata: mocks.createOperationMetadata }),
  createStreamEventManager: () => ({ publishAgentRuntimeInit: mocks.publishAgentRuntimeInit }),
}));

vi.mock('@/server/services/agentQuota', () => ({
  AgentQuotaService: vi.fn(function () {
    return {
      planDeviceRouting: mocks.planDeviceRouting,
      resolveDeviceRowId: async (id?: string) => (id ? `row-${id}` : undefined),
    };
  }),
}));

vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: vi.fn(function () {
    return { schedule: mocks.poolSchedule };
  }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    dispatchAgentRun: mocks.dispatchAgentRun,
    executeToolCall: mocks.executeToolCall,
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));

vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveDeviceDispatchAuthorizationFailure,
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findByDeviceId: vi.fn().mockResolvedValue(undefined),
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('@/server/services/sandbox/session', () => ({
  resolveSandboxSessionConfig: mocks.resolveSandboxSessionConfig,
}));

vi.mock('@/server/services/heterogeneousAgent/sandboxRunner', () => ({
  spawnHeteroSandbox: mocks.spawnHeteroSandbox,
}));

vi.mock('../finalizeHeteroDispatchError', () => ({
  finalizeHeteroDispatchError: mocks.finalizeHeteroDispatchError,
}));

vi.mock('./timeoutConfirmation', () => ({
  scheduleTimedOutDispatchConfirmation: mocks.scheduleTimedOutDispatchConfirmation,
}));

vi.mock('../codexDeviceRuntime', () => ({
  selectCodexDeviceDispatch: mocks.selectCodexDeviceDispatch,
}));

const createDeps = (overrides: Partial<HeteroDispatchDeps> = {}) => {
  const topicModel = {
    appendRunningOperationChild: vi.fn().mockResolvedValue(true),
    findById: vi.fn().mockResolvedValue({ metadata: {} }),
    patchRunningOperation: vi.fn().mockResolvedValue(true),
    updateMetadata: vi.fn().mockResolvedValue(undefined),
    settleRunningOperation: vi.fn().mockResolvedValue({ status: 'settled' }),
  };
  const deps = {
    bindTopicWorkingDirectory: vi.fn().mockResolvedValue(undefined),
    db: {} as any,
    getMarketService: vi.fn().mockRejectedValue(new Error('market unavailable')),
    messageModel: {
      query: vi.fn().mockResolvedValue([]),
      updateMetadata: vi.fn().mockResolvedValue(undefined),
    } as any,
    resolveDeviceWorkspaceId: vi.fn().mockResolvedValue(undefined),
    topicModel: topicModel as any,
    userId: 'user-1',
    withholdGatewayToken: false,
    ...overrides,
  } satisfies HeteroDispatchDeps;
  return { deps, topicModel };
};

const createCtx = (
  agencyConfig: Record<string, unknown>,
  overrides: Partial<ExecRunContext> = {},
): ExecRunContext =>
  ({
    agentConfig: { agencyConfig, id: 'agent-1', userId: 'author-1' },
    assistantMessageId: 'asst-1',
    canUseDevice: true,
    deviceAccessReason: 'owner',
    model: 'model',
    parentMessageId: 'parent-1',
    persistAgentId: 'agent-1',
    prompt: 'hello',
    provider: 'provider',
    resolvedAgentId: 'agent-1',
    runFacts: {} as any,
    topicId: 'topic-1',
    userMessageId: 'user-msg-1',
    ...overrides,
  }) as ExecRunContext;

const createInput = (
  heteroType: HeteroDispatchInput['heteroType'],
  overrides: Partial<HeteroDispatchInput> = {},
): HeteroDispatchInput => ({
  canManageAgent: true,
  heteroType,
  isPublicWorkspaceAgent: false,
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  selfMessageIds: new Set(),
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordStart.mockResolvedValue(true);
  mocks.lifecycleMergeMetadata.mockResolvedValue(true);
  mocks.waitForVerifyPlan.mockResolvedValue(undefined);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.selectCodexDeviceDispatch.mockResolvedValue({ kind: 'exec' });
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.planDeviceRouting.mockResolvedValue(null);
  mocks.executeToolCall.mockResolvedValue({ success: true });
  mocks.spawnHeteroSandbox.mockResolvedValue(undefined);
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
});

describe('dispatchHeteroAgent — lifecycle metadata persistence', () => {
  const remoteConfig = {
    executionTarget: 'device',
    heterogeneousProvider: { platformAgentId: 'platform-agent', type: 'openclaw' },
    boundDeviceId: 'dev-1',
  };
  const hostedConfig = {
    heterogeneousProvider: { delivery: 'inbox', externalAgentId: 'dot', type: 'external' },
  };

  it('does not contact the bound device when lifecycle metadata was not persisted', async () => {
    mocks.lifecycleMergeMetadata.mockResolvedValueOnce(false);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig),
      createInput('openclaw'),
    );

    expect(result).toMatchObject({ success: false });
    expect(mocks.publishAgentRuntimeInit).not.toHaveBeenCalled();
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });

  it('does not queue an inbox run when lifecycle metadata was not persisted', async () => {
    mocks.lifecycleMergeMetadata.mockResolvedValueOnce(false);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(hostedConfig, { canUseDevice: false }),
      createInput('external'),
    );

    expect(result).toMatchObject({ success: false });
    expect(mocks.publishAgentRuntimeInit).not.toHaveBeenCalled();
    expect(mocks.mergeOperationMetadata).not.toHaveBeenCalled();
  });
});
