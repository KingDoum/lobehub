import { describe, expect, it, vi } from 'vitest';

import {
  resolveAgentConfigWrite,
  withAgentConfigWriteLock,
} from '@/business/server/agent-share/agentConfig';
import * as gateSlot from '@/business/server/agent-share/gate';
import * as runtimeSlot from '@/business/server/agent-share/runtime';

import type * as DeviceAccess from './deviceAccess';

const mocks = vi.hoisted(() => ({ admits: vi.fn(), device: vi.fn(), find: vi.fn() }));
vi.mock('@/database/models/agentShare', () => ({
  AgentShareModel: {
    admitsVisitor: mocks.admits,
    findByShareId: mocks.find,
    isRunStillAuthorized: vi.fn(),
  },
}));
vi.mock('./deviceAccess', async (original) => ({
  ...(await original<typeof DeviceAccess>()),
  resolveShareVisitorDeviceAccess: mocks.device,
}));

const visitor = { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' };
const db = {} as Parameters<typeof runtimeSlot.isShareRunStillAuthorized>[0];

const scope = { agent: { autoSkillIds: [], disabledPluginIds: [] }, db, userId: 'creator-1' };
const live = {
  agentId: visitor.agentId,
  ownerId: scope.userId,
  shareConfig: {},
  shareId: visitor.shareId,
  workspaceId: null,
};

describe('Channel share authorization', () => {
  it('rejects a visitor whose share no longer exists before resolving any device', async () => {
    mocks.find.mockResolvedValueOnce(null);
    await expect(runtimeSlot.restoreShareGate(visitor, scope)).rejects.toThrow(
      'no longer authorizes',
    );
    expect(mocks.device).not.toHaveBeenCalled();
  });

  it('refuses a changed workspace or revoked admission before device lookup', async () => {
    mocks.find.mockResolvedValueOnce({ ...live, workspaceId: 'other' }).mockResolvedValueOnce(live);
    mocks.admits.mockResolvedValueOnce(false);
    await expect(runtimeSlot.restoreShareGate(visitor, scope)).rejects.toThrow(
      'no longer authorizes',
    );
    await expect(runtimeSlot.restoreShareGate(visitor, scope)).rejects.toThrow(
      'no longer authorizes',
    );
    expect(mocks.admits).toHaveBeenCalledOnce();
    expect(mocks.device).not.toHaveBeenCalled();
  });

  it('re-reads device permission instead of trusting the saved run', async () => {
    mocks.find.mockResolvedValueOnce(live);
    mocks.admits.mockResolvedValueOnce(true);
    mocks.device.mockResolvedValueOnce(false);
    await expect(
      runtimeSlot.restoreShareGate({ ...visitor, canUseDevice: true }, scope),
    ).resolves.toMatchObject({ ...visitor, canUseDevice: false });
    expect(mocks.device).toHaveBeenCalledWith(db, live, visitor.visitorUserId);
  });

  it('blocks an ungranted shell call', () => {
    expect(gateSlot.isShareBlockedBuiltinDispatch({}, 'lobe-local-system', 'runCommand')).toBe(
      true,
    );
  });

  it('leaves an agent config write alone', async () => {
    const value = { model: 'any-model' };
    const write = vi.fn(async () => 'saved');

    await expect(
      withAgentConfigWriteLock({ agentId: 'agent-1', db, userId: 'user-1', value }, write),
    ).resolves.toBe('saved');
    expect(write).toHaveBeenCalledWith(db);
    await expect(
      resolveAgentConfigWrite({
        agentId: 'agent-1',
        db,
        resolveModelSelection: vi.fn(),
        userId: 'user-1',
        value,
      }),
    ).resolves.toBe(value);
  });
});
