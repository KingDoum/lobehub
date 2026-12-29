/**
 * @vitest-environment happy-dom
 */
import type {
  ChannelDetail,
  ChannelListItem,
  ChannelPublicMessage,
  ChannelPublicThread,
} from '@lobechat/types';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ReplicaModule from '@/libs/replica';
import { mobileRoutes } from '@/spa/router/mobileRouter.config';
import { channelActions } from '@/store/channel';
import type * as UserSelectorsModule from '@/store/user/selectors';

import { ChannelConversation } from '../ChannelConversation';
import { resetChannelViewStates } from '../channelViewState';
import { ThreadPanel } from '../ThreadPanel';

interface DetailView {
  before?: number;
  channelId: string;
  threadId?: string | null;
}

const harness = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const revision = { current: 0 };
  return {
    detailFor: (_params: DetailView): ChannelDetail | undefined => undefined,
    errorFor: (_params: DetailView): unknown => undefined,
    lastQueued: undefined as unknown,
    list: [] as ChannelListItem[],
    listeners,
    getRevision: () => revision.current,
    notify: () => {
      revision.current += 1;
      listeners.forEach((listener) => listener());
    },
    outgoing: [] as unknown[],
    queueSend: vi.fn(),
    refreshDetail: vi.fn(),
    scope: 'user-self:workspace-1',
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key }),
}));

vi.mock('@/routes/(mobile)/_layout', async () => {
  const { Outlet } = await import('react-router');
  return { default: () => createElement(Outlet) };
});
vi.mock('@/routes/(mobile)/_page-layout', async () => {
  const { Outlet } = await import('react-router');
  return { default: () => createElement(Outlet) };
});
vi.mock('@/routes/(main)/[workspaceSlug]/_layout', async () => {
  const { Outlet } = await import('react-router');
  return { default: () => createElement(Outlet) };
});
vi.mock('@/routes/(main)/project/_layout', async () => {
  const { Outlet } = await import('react-router');
  return { default: () => createElement(Outlet) };
});

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: {
    enableChannels: (state: { enableChannels: boolean }) => state.enableChannels,
  },
  useServerConfigStore: (
    selector: (state: { enableChannels: boolean; serverConfigInit: boolean }) => unknown,
  ) => selector({ enableChannels: true, serverConfigInit: true }),
}));

vi.mock('@/store/channel', async () => {
  const { useSyncExternalStore } = await import('react');
  const useRevision = () =>
    useSyncExternalStore(harness.subscribe, harness.getRevision, harness.getRevision);
  const state = {
    get detailFor() {
      return harness.detailFor;
    },
    get errorFor() {
      return harness.errorFor;
    },
    get list() {
      return harness.list;
    },
    get outgoing() {
      return harness.outgoing;
    },
  };
  return {
    channelActions: {
      markRead: vi.fn(async () => {}),
      queueSend: vi.fn((input) => {
        harness.lastQueued = input;
        return harness.queueSend(input);
      }),
      refreshDetail: vi.fn(async (params: DetailView) => {
        await harness.refreshDetail(params);
        harness.notify();
      }),
      restoreOutbox: vi.fn(),
      retrySend: vi.fn(),
      useFetchDetail: vi.fn((params: DetailView | null) => {
        useRevision();
        return { error: params ? harness.errorFor(params) : undefined };
      }),
      useFetchList: () => {
        useRevision();
        return { error: undefined };
      },
    },
    channelSelectors: {
      detail: (params: DetailView) => (current: typeof state) => current.detailFor(params),
      list: (current: typeof state) => current.list,
      outgoing: () => (current: typeof state) => current.outgoing,
    },
    useChannelStore: <T>(selector: (current: typeof state) => T) =>
      useSyncExternalStore(
        harness.subscribe,
        () => selector(state),
        () => selector(state),
      ),
  };
});

vi.mock('@/libs/replica', async (importOriginal) => {
  const actual = await importOriginal<typeof ReplicaModule>();
  return {
    ...actual,
    cacheScope: {
      ...actual.cacheScope,
      get: () => harness.scope,
      use: () => harness.scope,
    },
  };
});

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/user/selectors', async (importOriginal) => {
  const actual = await importOriginal<typeof UserSelectorsModule>();
  return {
    ...actual,
    userProfileSelectors: {
      ...actual.userProfileSelectors,
      userId: () => 'user-self',
    },
  };
});
vi.mock('@/business/client/hooks/useFetchWorkspaceMembers', () => ({
  useFetchWorkspaceMembers: vi.fn(),
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));
vi.mock('@/services/channel', () => ({
  channelService: { list: vi.fn(async () => []) },
}));
vi.mock('@/components/server/MobileNavLayout', () => ({
  default: ({ children }: { children: ReactNode }) => createElement('div', {}, children),
}));
vi.mock('@/features/NavHeader', () => ({
  default: ({ left, right }: { left?: ReactNode; right?: ReactNode }) =>
    createElement('header', {}, left, right),
}));
vi.mock('@/features/EntityLink/host', () => ({
  EntityLinkHostProvider: ({ children }: { children: ReactNode }) =>
    createElement('div', {}, children),
}));
vi.mock('@/features/Conversation/store', () => ({
  createStore: () => ({}),
  Provider: ({ children }: { children: ReactNode }) => createElement('div', {}, children),
}));
vi.mock('@/features/Conversation/ChatItem', () => ({
  ChatItem: ({ belowMessage, message }: { belowMessage?: ReactNode; message: ReactNode }) =>
    createElement('article', {}, message, belowMessage),
}));
vi.mock('@/features/Conversation/Markdown', () => ({
  default: ({ children }: { children?: ReactNode }) => createElement('span', {}, children),
}));
vi.mock('@/components/CollapsibleContent', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/AgentAvatar', () => ({
  default: ({ agentId }: { agentId?: string }) =>
    createElement('span', { 'data-agent-id': agentId }),
}));
vi.mock('@/features/User/UserAvatar', () => ({
  default: () => createElement('span', { 'data-testid': 'user-avatar' }),
}));
vi.mock('@/features/AgentProfileCard/AgentProfilePopup', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/features/MemberProfileCard/MemberProfilePopup', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/AgentAvatar/HoverFollowAgentAvatar', () => ({
  HoverFollowAgentAvatar: () => null,
}));
vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    DropdownMenu: ({ children }: { children: ReactNode }) => createElement('span', {}, children),
  };
});

vi.mock('../MessageAttachments', () => ({ MessageAttachments: () => null }));
vi.mock('../MessageReceipts', () => ({ MessageRoutingStatus: () => null }));
vi.mock('../ReplyFailure', () => ({ ReplyFailureCard: () => null }));
vi.mock('../ProjectTaskBoard', () => ({ ProjectTaskBoard: () => null }));
vi.mock('../ArchivedNotice', () => ({
  ArchivedNotice: () => createElement('div', {}, 'archived notice'),
}));
vi.mock('../ReadOnlyNotice', () => ({
  ReadOnlyNotice: () => createElement('div', {}, 'read only notice'),
}));
vi.mock('../ReplyActivity', () => ({ ReplyActivity: () => null }));
vi.mock('../DraftThreadConversation', () => ({ DraftThreadConversation: () => null }));
vi.mock('../useThreadMenu', () => ({ useThreadMenu: () => () => [] }));
vi.mock('../useFeedFollow', () => ({
  useFeedFollow: (feedRef: { current: HTMLDivElement | null }) => (node: HTMLDivElement | null) => {
    feedRef.current = node;
  },
}));
vi.mock('../useFollowSent', () => ({ useFollowSent: () => () => {} }));
vi.mock('../useReplyTarget', () => ({
  useReplyTarget: () => ({
    clear: vi.fn(),
    select: vi.fn(),
    snapshot: () => ({}),
    target: null,
  }),
}));
vi.mock('../Composer', () => ({
  Composer: ({
    onQueue,
  }: {
    onQueue: (message: {
      attachments: [];
      content: string;
      fileIds: [];
      mentions: [];
      replyTo: undefined;
      replyToId: undefined;
    }) => void;
  }) =>
    createElement(
      'button',
      {
        onClick: () =>
          onQueue({
            attachments: [],
            content: 'Reply from integration test',
            fileIds: [],
            mentions: [],
            replyTo: undefined,
            replyToId: undefined,
          }),
      },
      'Send test reply',
    ),
}));
vi.mock('../useChannelProposals', () => ({
  useChannelProposals: () => ({
    error: undefined,
    hasMore: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
    mutate: vi.fn(),
    proposals: [],
  }),
}));
vi.mock('../useChannelsEnabled', () => ({ useChannelsEnabled: () => true }));
vi.mock('../CreateChannel', () => ({
  openChannelProposal: vi.fn(),
  openCreateChannel: vi.fn(),
}));
vi.mock('@/features/RightPanel', () => ({
  default: ({ children }: { children: ReactNode }) => createElement('aside', {}, children),
}));

const message = (
  id: string,
  content: string,
  sequence: number,
  author: ChannelPublicMessage['author'] = {
    avatar: null,
    id: 'user-1',
    name: 'Ann',
    type: 'user',
  },
) =>
  ({
    author,
    content,
    createdAt: new Date(Date.UTC(2026, 11, 19, 0, 0, sequence)),
    fileIds: [],
    id,
    mentions: [],
    routingStatus: 'routed',
    sequence,
  }) as ChannelPublicMessage;

const thread = (
  id: string,
  rootMessageId: string,
  rootSequence: number,
  title: string,
): ChannelPublicThread =>
  ({
    followerMemberIds: [],
    id,
    lastReply: {
      author: { avatar: null, id: 'agent-1', name: 'Agent', type: 'agent' },
      content: `${title} reply`,
      createdAt: new Date('2026-12-19T00:01:00Z'),
      id: `${rootMessageId}-last`,
    },
    replyCount: 1,
    rootMessageId,
    rootSequence,
    status: 'active',
    title,
  }) as ChannelPublicThread;

const detail = ({
  hasMore = false,
  messages = [],
  rootMessage = null,
  threads = [],
}: {
  hasMore?: boolean;
  messages?: ChannelPublicMessage[];
  rootMessage?: ChannelPublicMessage | null;
  threads?: ChannelPublicThread[];
}) =>
  ({
    attachments: [],
    channel: {
      agentId: null,
      agentPairKey: null,
      id: 'chn_1',
      status: 'active',
      title: 'Alpha',
    },
    hasMore,
    jobs: [],
    joined: true,
    members: [],
    messages,
    rootMessage,
    threads,
  }) as ChannelDetail;

const mainRoot = message('msg_root', 'Historical root', 100);
const mainReply = message('msg_reply', 'Visible root and reply', 101);
const historicalThread = thread('cht_hist', mainRoot.id, 100, 'Historical thread');
const latestDetail = detail({
  hasMore: true,
  messages: [message('msg_latest', 'Latest root', 200)],
});
const historicalMainDetail = detail({
  messages: [mainRoot],
  threads: [historicalThread],
});
const historicalThreadDetail = detail({
  messages: [mainReply],
  rootMessage: mainRoot,
  threads: [historicalThread],
});

const resetHarness = () => {
  resetChannelViewStates();
  harness.detailFor = () => undefined;
  harness.errorFor = () => undefined;
  harness.list = [];
  harness.lastQueued = undefined;
  harness.outgoing = [];
  harness.queueSend.mockClear();
  harness.refreshDetail.mockReset();
  vi.mocked(channelActions.useFetchDetail).mockClear();
  harness.scope = 'user-self:workspace-1';
};

beforeEach(() => {
  resetHarness();
  window.history.replaceState({ idx: 1 }, '');
});

let originalClientHeight: PropertyDescriptor | undefined;
let originalScrollHeight: PropertyDescriptor | undefined;

beforeAll(() => {
  originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return this.matches(
        '[aria-label="main"], [aria-label="thread"], [data-channel-list-scroller], [data-channel-thread-list-scroller]',
      )
        ? 300
        : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      return this.matches(
        '[aria-label="main"], [aria-label="thread"], [data-channel-list-scroller], [data-channel-thread-list-scroller]',
      )
        ? 1200
        : 0;
    },
  });
});

afterAll(() => {
  if (originalClientHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
  }
  if (originalScrollHeight) {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
  }
});

const renderMobile = (url: string) => {
  const router = createMemoryRouter(mobileRoutes, { initialEntries: [url] });
  const rendered = render(createElement(RouterProvider, { router }));
  return { rendered, router };
};

describe('mobile Channel routes and interaction', () => {
  it.each([
    '/channels/chn_1/threads',
    '/acme/channels/chn_1/threads',
    '/project/prj_1/channels/chn_1/threads',
    '/acme/project/prj_1/channels/chn_1/threads',
  ])('mounts the real thread list page at %s', async (url) => {
    harness.detailFor = () => historicalMainDetail;

    const { router } = renderMobile(url);

    expect(await screen.findByText('mobile.threads.title')).toBeTruthy();
    expect(screen.getByText('mobile.threads.activeCount')).toBeTruthy();
    expect(router.state.location.pathname).toBe(url);
    expect(
      vi
        .mocked(channelActions.useFetchDetail)
        .mock.calls.every(([view]) => !view || view.threadId === null),
    ).toBe(true);
  });

  it('restores the historical page, scroll and thread during a real card/reply/back flow', async () => {
    const start = '/acme/project/prj_1/channels/chn_1';
    harness.detailFor = ({ before, threadId }) => {
      if (threadId === 'cht_hist') return historicalThreadDetail;
      return before !== undefined ? historicalMainDetail : latestDetail;
    };

    const { router } = renderMobile(start);

    expect(await screen.findByText('Latest root')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'olderMessages' }));
    expect(await screen.findByText('Historical root')).toBeTruthy();

    const mainFeed = screen.getByLabelText('main');
    mainFeed.scrollTop = 180;
    fireEvent.scroll(mainFeed);
    fireEvent.click(
      screen
        .getAllByRole('button', { name: /Historical thread/ })
        .find((button) => !button.hasAttribute('aria-expanded'))!,
    );

    await waitFor(() => expect(router.state.location.pathname).toBe(`${start}/threads/cht_hist`));
    expect(await screen.findByText('Visible root and reply')).toBeTruthy();
    expect(screen.getByText('Historical root')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Send test reply' }));
    expect(harness.lastQueued).toEqual(
      expect.objectContaining({
        channelId: 'chn_1',
        content: 'Reply from integration test',
        threadId: 'cht_hist',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(start));
    expect(await screen.findByText('Historical root')).toBeTruthy();
    expect(screen.queryByText('Latest root')).toBeNull();
    await waitFor(() => expect(screen.getByLabelText('main').scrollTop).toBe(180));
  });

  it('restores the thread list position after opening a card from that list', async () => {
    harness.detailFor = ({ threadId }) =>
      threadId === 'cht_hist' ? historicalThreadDetail : historicalMainDetail;

    const { router } = renderMobile('/channels/chn_1/threads');

    const threadButton = await screen.findByRole('button', { name: /Historical thread/ });
    const scroller = document.querySelector<HTMLElement>('[data-channel-thread-list-scroller]')!;
    expect(scroller.style.overflowY).toBe('auto');
    scroller.scrollTop = 260;
    fireEvent.scroll(scroller);
    fireEvent.click(threadButton);

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/channels/chn_1/threads/cht_hist'),
    );
    expect(await screen.findByText('Visible root and reply')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/channels/chn_1/threads'));
    expect(await screen.findByRole('button', { name: /Historical thread/ })).toBeTruthy();
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>('[data-channel-thread-list-scroller]')!.scrollTop,
      ).toBe(260),
    );
  });

  it('uses the real list scroller and restores an expanded row after opening its thread', async () => {
    const listChannel = {
      agentId: null,
      createdAt: new Date(0),
      id: 'chn_1',
      projectId: null,
      title: 'Alpha',
    } as ChannelListItem;
    const listThread = thread('cht_list', mainRoot.id, 100, 'Listed thread');
    const listMain = detail({ messages: [mainRoot], threads: [listThread] });
    const listThreadView = detail({
      messages: [message('msg_list_reply', 'Listed reply', 102)],
      rootMessage: mainRoot,
      threads: [listThread],
    });
    harness.list = Array.from({ length: 12 }, (_, index) =>
      index === 0
        ? listChannel
        : {
            ...listChannel,
            id: `chn_other_${index}`,
            title: `Channel ${index}`,
          },
    );
    harness.detailFor = ({ threadId }) => (threadId === 'cht_list' ? listThreadView : listMain);

    const { router } = renderMobile('/channels');

    expect(await screen.findByText('Alpha')).toBeTruthy();
    const alphaRow = screen.getByText('Alpha').closest<HTMLElement>('[data-channel-row]')!;
    fireEvent.click(within(alphaRow).getByRole('button', { name: 'mobile.toggleThreads' }));
    const threadButton = await screen.findByRole('button', { name: /Listed thread/ });
    expect(screen.getByText('Listed thread reply')).toBeTruthy();
    const scroller = document.querySelector<HTMLElement>('[data-channel-list-scroller]')!;
    expect(scroller.style.overflowY).toBe('auto');
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    scroller.scrollTop = 240;
    fireEvent.scroll(scroller);
    fireEvent.click(threadButton);

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/channels/chn_1/threads/cht_list'),
    );
    expect(await screen.findByText('Listed reply')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/channels'));
    await screen.findByRole('button', { name: /Listed thread/ });
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('[data-channel-list-scroller]')!.scrollTop).toBe(
        240,
      ),
    );
  });

  it('separates pinned rows and summarizes unread work without rendering collapsed rows', async () => {
    const base = {
      agentId: null,
      createdAt: new Date(0),
      id: 'base',
      projectId: null,
      title: 'Base',
    } as ChannelListItem;
    harness.list = [
      { ...base, id: 'pinned', pinnedAt: new Date(2), title: 'Pinned channel', unreadCount: 1 },
      { ...base, hidden: true, id: 'hidden', pinnedAt: new Date(3), title: 'Hidden channel' },
      {
        ...base,
        id: 'person-1',
        mentionCount: 1,
        peerUserId: 'user-2',
        title: 'Person one',
        unreadCount: 2,
      },
      {
        ...base,
        id: 'person-2',
        mentionCount: 2,
        peerUserId: 'user-3',
        title: 'Person two',
        unreadCount: 4,
      },
    ];

    renderMobile('/channels');

    const pinnedHeader = (await screen.findByText('mobile.groups.pinned')).closest('button')!;
    expect(within(pinnedHeader).getByText('1')).toBeTruthy();
    expect(screen.getAllByText('Pinned channel')).toHaveLength(1);
    expect(screen.queryByText('Hidden channel')).toBeNull();

    const peopleHeader = screen.getByText('mobile.groups.people').closest('button')!;
    expect(within(peopleHeader).getByText('@3')).toBeTruthy();
    expect(within(peopleHeader).getByText('6')).toBeTruthy();
    expect(screen.queryByText('Person one')).toBeNull();
  });

  it('labels queued, running, blocked and stopping work without calling queued work replying', async () => {
    const base = {
      agentId: null,
      createdAt: new Date(0),
      id: 'task-channel',
      projectId: null,
      title: 'Task channel',
    } as ChannelListItem;
    const job = (patch: Record<string, unknown>) => ({
      blockedCode: null,
      id: 'job',
      memberId: 'agent-1',
      publicationRevoked: false,
      status: 'queued',
      threadId: null,
      writerHeld: false,
      ...patch,
    });
    const cases = [
      ['queued', job({}), 'mobile.tasks.queued'],
      ['running', job({ status: 'running' }), 'mobile.tasks.running'],
      ['blocked', job({ blockedCode: 'member_busy' }), 'mobile.tasks.blocked'],
      [
        'stopping',
        job({ publicationRevoked: true, status: 'cancelled', writerHeld: true }),
        'mobile.tasks.stopping',
      ],
    ] as const;

    renderMobile('/channels');
    for (const [, replyJob, label] of cases) {
      act(() => {
        harness.list = [{ ...base, replyJobs: [replyJob as never] }];
        harness.notify();
      });
      expect(await screen.findByText(label)).toBeTruthy();
      if (label !== 'mobile.tasks.running') {
        expect(screen.queryByText('mobile.tasks.running')).toBeNull();
      }
    }
  });

  it('renders real preview fields, fallback portraits and Channel markers', async () => {
    const base = {
      agentId: null,
      createdAt: new Date(0),
      id: 'base',
      projectId: null,
      title: 'Base',
    } as ChannelListItem;
    const message = (patch: Record<string, unknown>) => ({
      attachments: null,
      author: { id: 'user-self', name: 'Me', type: 'user' },
      content: '',
      createdAt: new Date(1),
      thread: null,
      ...patch,
    });
    harness.list = [
      {
        ...base,
        id: 'thread-preview',
        lastMessage: message({
          content: '# Result\n\n**Ship** it\n<#cht_2>',
          thread: { id: 'cht_2', title: 'Release plan' },
        }),
        title: 'Thread preview',
      },
      {
        ...base,
        id: 'card-preview',
        lastMessage: message({
          card: { name: 'Mia', type: 'user' },
          content: '[Contact card] Mia',
          kind: 'contact',
        }),
        title: 'Card preview',
      },
      {
        ...base,
        id: 'voice-preview',
        lastMessage: message({
          content: 'The release is ready',
          kind: 'voice',
          voice: { durationMs: 12_400 },
        }),
        title: 'Voice preview',
      },
      {
        ...base,
        agentId: 'agt_preview',
        id: 'agent-preview',
        lastMessage: message({
          author: { id: 'agt_preview', name: 'Builder', type: 'agent' },
          content: 'Ready',
        }),
        memberAvatars: [
          {
            actorType: 'agent',
            avatar: null,
            backgroundColor: null,
            id: 'agt_preview',
            name: 'Builder',
          },
        ],
        notificationsMuted: true,
        pinnedAt: new Date(2),
        projectId: 'prj_1',
        title: 'Agent preview',
      },
    ];

    const { rendered } = renderMobile('/channels');

    expect(await screen.findAllByText('mobile.preview.you')).toBeTruthy();
    expect(screen.getByText('Release plan')).toBeTruthy();
    expect(screen.getByText('Result Ship it')).toBeTruthy();
    expect(screen.getByText('mobile.preview.contactCard')).toBeTruthy();
    expect(screen.getByText('Mia')).toBeTruthy();
    expect(screen.getByText('mobile.preview.voice')).toBeTruthy();
    expect(screen.getByText('0:12')).toBeTruthy();
    expect(screen.getByText('The release is ready')).toBeTruthy();
    expect(screen.getByLabelText('mobile.groups.pinned')).toBeTruthy();
    expect(screen.getByLabelText('mobile.markers.muted')).toBeTruthy();
    expect(screen.getByLabelText('mobile.markers.project')).toBeTruthy();
    expect(rendered.container.querySelector('[data-agent-id="agt_preview"]')).toBeTruthy();
  });

  it('does not carry an expanded row into another workspace view', async () => {
    const listChannel = {
      agentId: null,
      createdAt: new Date(0),
      id: 'chn_1',
      projectId: null,
      title: 'Alpha',
    } as ChannelListItem;
    const listThread = thread('cht_list', mainRoot.id, 100, 'Listed thread');
    const listMain = detail({ messages: [mainRoot], threads: [listThread] });
    harness.list = [listChannel];
    harness.detailFor = () => listMain;

    const { router } = renderMobile('/channels');

    expect(await screen.findByText('Alpha')).toBeTruthy();
    const alphaRow = screen.getByText('Alpha').closest<HTMLElement>('[data-channel-row]')!;
    fireEvent.click(within(alphaRow).getByRole('button', { name: 'mobile.toggleThreads' }));
    expect(await screen.findByRole('button', { name: /Listed thread/ })).toBeTruthy();

    harness.scope = 'user-self:workspace-2';
    act(() => {
      void router.navigate('/acme/channels');
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/acme/channels'));
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Listed thread/ })).toBeNull();
  });

  it.each(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'])(
    'hides a cached thread list after revalidation returns %s',
    async (code) => {
      harness.detailFor = () => historicalMainDetail;
      renderMobile('/channels/chn_1/threads');

      expect(await screen.findByText('Historical thread')).toBeTruthy();
      act(() => {
        harness.errorFor = () => ({ data: { code } });
        harness.notify();
      });

      await waitFor(() => expect(screen.queryByText('Historical thread')).toBeNull());
    },
  );

  it('offers retry after a transient failure with cached thread content', async () => {
    harness.detailFor = () => historicalMainDetail;
    harness.refreshDetail.mockImplementation(async () => {
      harness.errorFor = () => undefined;
    });
    renderMobile('/channels/chn_1/threads');

    expect(await screen.findByText('Historical thread')).toBeTruthy();
    act(() => {
      harness.errorFor = () => new Error('network unavailable');
      harness.notify();
    });

    expect(await screen.findByText('Historical thread')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'error.retry' }));

    await waitFor(() => expect(harness.refreshDetail).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'error.retry' })).toBeNull());
    expect(screen.getByText('Historical thread')).toBeTruthy();
  });
});

describe('desktop shared conversation regression', () => {
  it('keeps main auto-follow and a side thread independent in the real ThreadPanel', async () => {
    const sideThread = thread('cht_side', mainRoot.id, 100, 'Side thread');
    const mainDetail = detail({ messages: [mainRoot], threads: [sideThread] });
    const threadDetail = detail({
      messages: [message('msg_side', 'Side reply', 130)],
      rootMessage: mainRoot,
      threads: [sideThread],
    });
    harness.detailFor = ({ threadId }) => (threadId ? threadDetail : mainDetail);

    const Probe = () => {
      return createElement(
        MemoryRouter,
        { initialEntries: ['/channels/chn_1'] },
        createElement(
          'div',
          {},
          createElement(ChannelConversation, { channelId: 'chn_1', threadId: null }),
          createElement(ThreadPanel, {
            detail: mainDetail,
            draft: null,
            onClose: vi.fn(),
            onOpenPage: vi.fn(),
            onSendDraft: vi.fn(),
            threadId: 'cht_side',
          }),
        ),
      );
    };

    render(createElement(Probe));

    const mainFeed = await screen.findByLabelText('main');
    const threadFeed = document.querySelector<HTMLElement>(
      '[data-channel-conversation="cht_side"] [aria-label="thread"]',
    )!;
    expect(mainFeed.scrollTop).toBeGreaterThanOrEqual(
      mainFeed.scrollHeight - mainFeed.clientHeight,
    );
    expect(threadFeed.scrollTop).toBeGreaterThanOrEqual(
      threadFeed.scrollHeight - threadFeed.clientHeight,
    );

    mainFeed.scrollTop = 220;
    fireEvent.scroll(mainFeed);
    threadFeed.scrollTop = 140;
    fireEvent.scroll(threadFeed);

    act(() => {
      harness.notify();
    });
    expect(mainFeed.scrollTop).toBe(220);
    expect(threadFeed.scrollTop).toBe(140);
  });
});
