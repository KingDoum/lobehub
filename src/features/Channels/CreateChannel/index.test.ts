import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChannelAgentDraft } from './agentEnvironment';
import { CreateChannel } from './index';

const actions = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue('new'),
  rejectProposal: vi.fn(),
}));
vi.mock('@/services/channel', () => ({ channelService: actions }));
vi.mock('@/store/channel', () => ({ channelActions: actions }));
vi.mock('@/components/AsyncError', () => ({ default: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('./PeopleOptions', () => ({ usePersonName: () => String }));
vi.mock('./useChannelAgentOptions', () => ({
  useChannelAgentOptions: () => ({ agents: [{ id: 'lead' }, { id: 'worker' }] }),
}));
vi.mock('@lobehub/ui', () => ({
  Button: 'button',
  Flexbox: 'div',
  Icon: () => null,
  Input: 'input',
  Text: 'span',
  TextArea: 'textarea',
  Select: () => null,
  useModalContext: () => ({ close: vi.fn(), setCanDismissByClickOutside: vi.fn() }),
}));
vi.mock('./MemberSelection', () => ({
  MemberSelection: ({
    value,
    onChange,
  }: {
    value: ChannelAgentDraft[];
    onChange: (v: ChannelAgentDraft[]) => void;
  }) => {
    useEffect(() => {
      if (value.some((a) => !a.initialized))
        onChange(value.map((a) => ({ ...a, initialized: true })));
    }, [value, onChange]);
    return null;
  },
}));
const proposal = {
  id: 'draft',
  title: 'Release',
  proposer: 'CEO',
  coordinatorAgentId: 'lead',
  agents: [
    { agentId: 'lead', codexModel: 'gpt-6.3-astra' },
    { agentId: 'worker', codexModel: 'deepseek-flash' },
  ],
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe('Channel creation', () => {
  it('waits for explicit approval and submits the reviewed opening and both model choices', async () => {
    const onCreated = vi.fn();
    render(createElement(CreateChannel, { proposal, onCreated }));
    fireEvent.change(screen.getByLabelText('proposal.opening'), {
      target: { value: '  Start here  ' },
    });
    expect(actions.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('proposal.approve'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('new'));
    expect(actions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        proposalId: 'draft',
        agents: proposal.agents,
        coordinatorAgentId: 'lead',
        opening: 'Start here',
      }),
    );
  });
  it('rejects without creating', async () => {
    const onRejected = vi.fn();
    render(createElement(CreateChannel, { proposal, onRejected }));
    fireEvent.click(screen.getByText('proposal.reject'));
    await waitFor(() => expect(onRejected).toHaveBeenCalled());
    expect(actions.rejectProposal).toHaveBeenCalledWith('draft');
    expect(actions.create).not.toHaveBeenCalled();
  });
  it('allows manual creation without a proposal', () => {
    render(createElement(CreateChannel, {}));
    fireEvent.change(screen.getByLabelText('nameOptional'), { target: { value: 'Manual' } });
    fireEvent.click(screen.getByText('submit'));
    expect(actions.create).toHaveBeenCalledWith({
      title: 'Manual',
      agents: [],
      userIds: [],
      joinProject: true,
      projectId: undefined,
    });
  });
});
