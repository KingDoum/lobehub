import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
}));

vi.mock('@/server/services/memory/userMemory/access', () => ({
  resolveOperationMemoryAccess: mocks.resolve,
}));

const { assertOperationMemoryAccess, memoryAccessRequirementForProcedure } =
  await import('./operationMemoryAccess');

const auth = {
  heteroCallerCapabilities: ['caller:act'],
  heteroCallerOperationScope: 'op_1',
  serverDB: {} as never,
  userId: 'u_1',
};

describe('assertOperationMemoryAccess', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve.mockResolvedValue({
      allowedApis: new Set(['searchUserMemory', 'queryTaxonomyOptions']),
      read: true,
    });
  });

  it('does nothing for an ordinary signed-in user request, including mutations', async () => {
    await assertOperationMemoryAccess(
      {
        ...auth,
        heteroCallerCapabilities: undefined,
        heteroCallerOperationScope: undefined,
      },
      'restricted',
    );
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('fails closed when a caller:act token loses its operation scope', async () => {
    await expect(
      assertOperationMemoryAccess(
        {
          ...auth,
          heteroCallerCapabilities: ['caller:act'],
          heteroCallerOperationScope: undefined,
        },
        'searchUserMemory',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('fails closed when an operation scope is present without caller:act', async () => {
    await expect(
      assertOperationMemoryAccess(
        {
          ...auth,
          heteroCallerCapabilities: undefined,
        },
        'searchUserMemory',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('does not treat an operation-own token as a caller:act memory request', async () => {
    await assertOperationMemoryAccess(
      {
        ...auth,
        heteroCallerCapabilities: undefined,
        heteroCallerOperationScope: undefined,
        heteroOperationCapabilities: ['caller:act'],
        heteroOperationScope: 'op_own_route',
      } as never,
      'searchUserMemory',
    );
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('requires the specific read API allowed by the operation policy', async () => {
    await expect(assertOperationMemoryAccess(auth, 'searchUserMemory')).resolves.toBeUndefined();
    await expect(
      assertOperationMemoryAccess(auth, 'queryTaxonomyOptions'),
    ).resolves.toBeUndefined();

    mocks.resolve.mockResolvedValueOnce({
      allowedApis: new Set(['queryTaxonomyOptions']),
      read: true,
    });
    await expect(assertOperationMemoryAccess(auth, 'searchUserMemory')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    mocks.resolve.mockResolvedValueOnce({
      allowedApis: new Set(['searchUserMemory']),
      read: true,
    });
    await expect(assertOperationMemoryAccess(auth, 'queryTaxonomyOptions')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('always refuses restricted and mutating procedures for caller:act', async () => {
    await expect(assertOperationMemoryAccess(auth, 'restricted')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses shared-channel or visitor operations at the memory route boundary', async () => {
    mocks.resolve.mockResolvedValue({
      allowedApis: new Set(),
      read: false,
      reason: 'private-chat-only',
    });

    await expect(assertOperationMemoryAccess(auth, 'searchUserMemory')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Personal memory is not available to this operation',
    });
  });

  it.each([
    ['query', 'userMemory.getPersona', 'searchUserMemory'],
    ['query', 'userMemory.getActivities', 'searchUserMemory'],
    ['query', 'userMemories.searchMemory', 'searchUserMemory'],
    ['query', 'userMemories.retrieveMemoryForTopic', 'searchUserMemory'],
    ['query', 'userMemories.queryTaxonomyOptions', 'queryTaxonomyOptions'],
    ['query', 'userMemory.getMemoryExtractionTask', 'restricted'],
    ['mutation', 'userMemory.createIdentity', 'restricted'],
    ['mutation', 'userMemory.updatePreference', 'restricted'],
    ['mutation', 'userMemory.deletePreference', 'restricted'],
    ['mutation', 'userMemory.deleteAll', 'restricted'],
    ['mutation', 'userMemory.deletePersona', 'restricted'],
    ['mutation', 'userMemory.requestMemoryFromChatTopic', 'restricted'],
    ['mutation', 'userMemories.toolAddPreferenceMemory', 'restricted'],
    ['mutation', 'userMemories.toolUpdateIdentityMemory', 'restricted'],
    ['mutation', 'userMemories.toolRemoveIdentityMemory', 'restricted'],
    ['mutation', 'userMemories.reEmbedMemories', 'restricted'],
    ['query', 'userMemories.futureRead', 'restricted'],
    ['mutation', 'userMemory.futureWrite', 'restricted'],
  ] as const)('maps %s %s to %s', (type, path, requirement) => {
    expect(memoryAccessRequirementForProcedure(type, path)).toBe(requirement);
  });
});
