import type { DesktopPetStatus, DesktopPetStatusItem } from '@lobechat/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DESKTOP_PET_ANIMATIONS,
  DESKTOP_PET_DAILY_ANIMATIONS,
  DESKTOP_PET_DAILY_DELAY_MS,
  DESKTOP_PET_DAILY_MAX_DURATION_MS,
} from './desktopPetAnimations';
import { DesktopPetView, isDesktopPetRoute } from './DesktopPetHost';
import { DESKTOP_PET_SLEEP_AFTER_IDLE_MS } from './useDesktopPetDisplayMood';
import type { DesktopPetSubscriptionResult } from './useDesktopPetStatus';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === 'desktopPet.topic.anonymous') return `Topic #${values?.index}`;
      if (key === 'desktopPet.topic.open') return `Open ${values?.label}`;
      if (key === 'desktopPet.status.waiting') return `${values?.count} topics need you`;
      if (key === 'desktopPet.status.channelRunning')
        return `Channel agents working · ${values?.count}`;
      if (key === 'desktopPet.status.running') return `${values?.count} topics are running`;
      return key;
    },
  }),
}));

const item = (values: Partial<DesktopPetStatusItem> = {}): DesktopPetStatusItem => ({
  activity: 'waitingForHuman',
  agentId: 'agent-1',
  operationId: 'operation-1',
  reason: 'approvalPending',
  since: new Date(0),
  sinceSource: 'interventionCreatedAt',
  topicId: 'topic-1',
  ...values,
});

const status = ({
  item: topicItem = item(),
  summary = { failed: 0, running: 0, waitingForHuman: 1 },
}: {
  item?: DesktopPetStatusItem;
  summary?: DesktopPetStatus['summary'];
} = {}): DesktopPetStatus => ({
  activity:
    summary.waitingForHuman > 0
      ? 'waitingForHuman'
      : summary.failed > 0
        ? 'failed'
        : summary.running > 0
          ? 'running'
          : 'idle',
  generatedAt: new Date(),
  recentDone: [],
  summary,
  topics: [{ item: topicItem, topicId: topicItem.topicId }],
  totalTopics: 1,
  truncated: false,
  version: 1,
});

const result = (
  data: DesktopPetStatus | null,
  values: Partial<DesktopPetSubscriptionResult> = {},
): DesktopPetSubscriptionResult => ({
  celebration: null,
  connection: data ? 'ready' : 'loading',
  data,
  error: null,
  isStale: false,
  refresh: vi.fn(),
  ...values,
});

const renderView = (
  subscription: DesktopPetSubscriptionResult,
  reducedMotion = false,
  privacy = { includeAgentName: false, includeTopicTitle: false },
) =>
  render(
    <MemoryRouter>
      <DesktopPetView {...privacy} reducedMotion={reducedMotion} status={subscription} />
    </MemoryRouter>,
  );

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('desktop pet host', () => {
  it.each([
    [1, 0, 'personal'],
    [0, 2, 'channel'],
    [1, 2, 'mixed'],
  ] as const)(
    'keeps work visible while cheering and stretching (%i, %i)',
    (running, channelRunning, mode) => {
      vi.useFakeTimers();
      const { container } = renderView(
        result(status({ summary: { running, channelRunning, failed: 0, waitingForHuman: 0 } })),
      );
      const work = () => container.querySelector(`[data-pet-work="${mode}"]`);
      const video = container.querySelector('video')!;
      expect(work()).toBeTruthy();
      fireEvent.click(screen.getByRole('button'));
      expect(screen.queryByText('desktopPet.action.dance')).toBeNull();
      fireEvent.click(screen.getByText('desktopPet.action.cheer'));
      expect(container.querySelector('[data-pet-heart]')).toBeTruthy();
      expect(container.querySelector('video')).toBe(video);
      act(() => vi.advanceTimersByTime(1800));
      expect(container.querySelector('[data-pet-heart]')).toBeNull();
      act(() => vi.advanceTimersByTime(90_000));
      expect(container.querySelector('[data-pet-animation="stretch"]')).toBeTruthy();
      expect(work()).toBeTruthy();
      fireEvent.ended(container.querySelector('video')!);
      expect(container.querySelector('[data-pet-animation="working"]')).toBeTruthy();
    },
  );

  it('wakes on a pat, plays requests once and cancels on approval', () => {
    vi.useFakeTimers();
    const idle = result(status({ summary: { running: 0, failed: 0, waitingForHuman: 0 } }));
    const { container, rerender } = renderView(idle);
    act(() => vi.advanceTimersByTime(DESKTOP_PET_SLEEP_AFTER_IDLE_MS));
    const button = screen.getByRole('button');
    fireEvent.contextMenu(button);
    expect(container.querySelector('[data-desktop-pet="idle"]')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    fireEvent.click(screen.getByText('desktopPet.action.dance'));
    expect(container.querySelector('[data-pet-animation="dance"]')).toBeTruthy();
    expect(container.querySelector('video')?.loop).toBe(false);
    fireEvent.ended(container.querySelector('video')!);
    expect(container.querySelector('[data-pet-animation="idle"]')).toBeTruthy();
    fireEvent.click(screen.getByText('desktopPet.action.cube'));
    expect(container.querySelector('[data-pet-animation="play-cube"]')).toBeTruthy();
    rerender(
      <MemoryRouter>
        <DesktopPetView reducedMotion={false} status={result(status())} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-pet-animation="waiting"]')).toBeTruthy();
    expect(screen.queryByText('desktopPet.action.dance')).toBeNull();
    fireEvent.contextMenu(button);
    expect(container.querySelector('[data-pet-heart]')).toBeNull();
  });

  it('keeps reactions and work indicators static with reduced motion', () => {
    const { container } = renderView(
      result(status({ summary: { running: 1, channelRunning: 2, failed: 0, waitingForHuman: 0 } })),
      true,
    );
    fireEvent.contextMenu(screen.getByRole('button'));
    expect(container.querySelector('[data-pet-heart]')).toBeTruthy();
    expect(container.querySelector('video, animate, animateTransform')).toBeNull();
  });

  it.each([false, true])(
    'shows live channel activity without a topic link, names enabled %s',
    (includeAgentName) => {
      const data = status({
        summary: { channelRunning: 2, failed: 0, running: 0, waitingForHuman: 0 },
      });
      data.topics = [];
      data.totalTopics = 0;
      data.channelAgentNames = ['Curator', 'CEO'];
      const { container } = renderView(result(data), false, {
        includeAgentName,
        includeTopicTitle: false,
      });
      expect(container.querySelector('[data-desktop-pet="running"]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Channel agents working · 2' }));
      expect(screen.queryByText('desktopPet.panel.empty')).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
      expect(!!screen.queryByText('Curator · CEO')).toBe(includeAgentName);
    },
  );

  it('shows both running titles before opening and removes them when privacy changes', () => {
    const data = status({ summary: { failed: 0, running: 2, waitingForHuman: 0 } });
    data.topics = ['Build CLI', 'Deploy web'].map((topicTitle) => ({
      topicId: topicTitle,
      item: item({ activity: 'running', reason: null, topicId: topicTitle, topicTitle }),
    }));
    data.totalTopics = 2;
    const subscription = result(data);
    const { rerender } = renderView(subscription, false, {
      includeAgentName: false,
      includeTopicTitle: true,
    });
    const button = screen.getByRole('button');
    expect(screen.getByRole('link', { name: 'Open Build CLI' }).getAttribute('href')).toContain(
      '/agent/agent-1/',
    );
    expect(screen.getByRole('link', { name: 'Open Deploy web' })).toBeTruthy();
    expect(button.title).toContain('2 topics are running');
    rerender(
      <MemoryRouter>
        <DesktopPetView reducedMotion status={subscription} />
      </MemoryRouter>,
    );
    expect(button.parentElement?.outerHTML).not.toMatch(/Build CLI|Deploy web/);
  });

  it('keeps pending and running counts separate and hides stale titles', () => {
    const data = status({ summary: { failed: 0, running: 1, waitingForHuman: 1 } });
    data.topics.push({
      topicId: 'other',
      item: item({ activity: 'running', reason: null, topicId: 'other', topicTitle: 'Build CLI' }),
    });
    data.totalTopics = 2;
    const { rerender } = renderView(result(data), false, {
      includeAgentName: false,
      includeTopicTitle: true,
    });
    const button = screen.getByRole('button');
    expect(button.title).toContain('1 topics need you · 1 topics are running');
    expect(button.title).toContain('Build CLI');
    rerender(
      <MemoryRouter>
        <DesktopPetView
          includeTopicTitle
          reducedMotion
          size={208}
          status={result(data, { isStale: true })}
        />
      </MemoryRouter>,
    );
    expect(button.outerHTML).not.toContain('Build CLI');
    expect(button.parentElement?.style.width).toBe('208px');
    expect(Number.parseFloat(button.parentElement!.style.left) + 208).toBeLessThanOrEqual(
      window.innerWidth,
    );
  });

  it('limits the pet to personal chat entry routes', () => {
    expect(isDesktopPetRoute('/')).toBe(true);
    expect(isDesktopPetRoute('/agent/agent-1')).toBe(true);
    expect(isDesktopPetRoute('/agent/agent-1/topic-1')).toBe(true);
    expect(isDesktopPetRoute('/group/group-1/topic-1')).toBe(true);
    expect(isDesktopPetRoute('/settings/appearance')).toBe(false);
    expect(isDesktopPetRoute('/share/topic-1')).toBe(false);
    expect(isDesktopPetRoute('/popup/agent/topic-1')).toBe(false);
  });

  it.each([
    [
      'failed',
      'failed',
      result(
        status({
          summary: { failed: 1, running: 0, waitingForHuman: 0 },
        }),
      ),
    ],
    [
      'running',
      'running',
      result(
        status({
          summary: { failed: 0, running: 1, waitingForHuman: 0 },
        }),
      ),
    ],
    [
      'idle',
      'idle',
      result({
        ...status(),
        summary: { failed: 0, running: 0, waitingForHuman: 0 },
        topics: [],
        totalTopics: 0,
      }),
    ],
    [
      'celebrating',
      'celebrating',
      result(
        {
          ...status(),
          summary: { failed: 0, running: 0, waitingForHuman: 0 },
          topics: [],
          totalTopics: 0,
        },
        {
          celebration: {
            activity: 'completed',
            agentId: 'agent-1',
            completionId: 'operation-1:completed',
            operationId: 'operation-1',
            reason: 'completed',
            since: new Date(0),
            sinceSource: 'operationCompletedAt',
            topicId: 'topic-1',
          },
        },
      ),
    ],
    ['connecting', 'connecting', result(null)],
    [
      'disconnected',
      'disconnected',
      result(status(), {
        connection: 'error',
        error: 'network',
        isStale: true,
      }),
    ],
  ])('renders the %s sprite state', (_name, mood, subscription) => {
    const { container } = renderView(subscription);
    expect(container.querySelector(`[data-desktop-pet="${mood}"]`)).toBeTruthy();
  });

  it('plays the matching local video and keeps the pet usable when decoding fails', () => {
    const { container } = renderView(result(status()));
    const video = container.querySelector('video')!;

    expect(video.getAttribute('src')).toBe(DESKTOP_PET_ANIMATIONS.waiting.video);
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);

    fireEvent.error(video);
    const poster = container.querySelector('img')!;
    expect(poster.getAttribute('src')).toBe(DESKTOP_PET_ANIMATIONS.waiting.poster);

    fireEvent.error(poster);
    expect(container.querySelector('[data-pet-fallback="true"]')).toBeTruthy();
  });

  it('recovers from failed or stalled daily animations and excludes failed clips', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const idle = result(
      status({
        summary: { failed: 0, running: 0, waitingForHuman: 0 },
      }),
    );
    const { container } = renderView(idle);

    act(() => vi.advanceTimersByTime(DESKTOP_PET_DAILY_DELAY_MS));
    expect(
      container.querySelector('[data-pet-animation]')?.getAttribute('data-pet-animation'),
    ).toBe(DESKTOP_PET_DAILY_ANIMATIONS[0]);

    fireEvent.error(container.querySelector('video')!);
    expect(container.querySelector('[data-pet-animation="idle"]')).toBeTruthy();

    act(() => vi.advanceTimersByTime(DESKTOP_PET_DAILY_DELAY_MS));
    expect(
      container.querySelector('[data-pet-animation]')?.getAttribute('data-pet-animation'),
    ).toBe(DESKTOP_PET_DAILY_ANIMATIONS[1]);

    act(() => vi.advanceTimersByTime(DESKTOP_PET_DAILY_MAX_DURATION_MS));
    expect(container.querySelector('[data-pet-animation="idle"]')).toBeTruthy();
  });

  it('sleeps after sustained idle and wakes when work resumes', () => {
    vi.useFakeTimers();
    const idle = result(
      status({
        summary: { failed: 0, running: 0, waitingForHuman: 0 },
      }),
    );
    const running = result(
      status({
        summary: { failed: 0, running: 1, waitingForHuman: 0 },
      }),
    );
    const { container, rerender } = renderView(idle);

    act(() => vi.advanceTimersByTime(DESKTOP_PET_SLEEP_AFTER_IDLE_MS - 1));
    expect(container.querySelector('[data-desktop-pet="idle"]')).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector('[data-desktop-pet="sleeping"]')).toBeTruthy();

    rerender(
      <MemoryRouter>
        <DesktopPetView reducedMotion={false} status={running} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-desktop-pet="running"]')).toBeTruthy();

    rerender(
      <MemoryRouter>
        <DesktopPetView reducedMotion={false} status={idle} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-desktop-pet="idle"]')).toBeTruthy();
    act(() => vi.advanceTimersByTime(DESKTOP_PET_SLEEP_AFTER_IDLE_MS - 1));
    expect(container.querySelector('[data-desktop-pet="idle"]')).toBeTruthy();
  });

  it('opens one keyboard-focusable topic panel and links to the exact topic', () => {
    const { container } = renderView(result(status()));
    const trigger = screen.getByRole('button', { name: '1 topics need you' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'desktopPet.panel.title' });
    expect(dialog).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Open Topic #1' })).toHaveAttribute(
      'href',
      '/agent/agent-1/topic-1',
    );
    expect(container.querySelector('[data-desktop-pet="waiting"]')).toBeTruthy();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('numbers multiple anonymous topics in order and explains a truncated list', () => {
    const data = status();
    data.topics = [
      { item: item(), topicId: 'topic-1' },
      {
        item: item({
          activity: 'running',
          operationId: 'operation-2',
          reason: 'waitingForTool',
          topicId: 'topic-2',
        }),
        topicId: 'topic-2',
      },
    ];
    data.totalTopics = 52;
    data.truncated = true;
    renderView(result(data));
    fireEvent.click(screen.getByRole('button', { name: '1 topics need you' }));

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual([
      'Open Topic #1',
      'Open Topic #2',
    ]);
    expect(screen.getByText('desktopPet.panel.truncated')).toBeTruthy();
  });

  it('uses anonymous numbering and keeps unauthorized labels out of DOM and accessible names', () => {
    const rawItem = {
      ...item(),
      agentTitle: 'Secret agent',
      privateTopicDescription: 'Secret topic',
    } as DesktopPetStatusItem;
    renderView(result(status({ item: rawItem })));
    fireEvent.click(screen.getByRole('button', { name: '1 topics need you' }));

    expect(screen.getByText('Topic #1')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Secret agent');
    expect(document.body.textContent).not.toContain('Secret topic');
    for (const element of document.querySelectorAll('[aria-label]')) {
      expect(element.getAttribute('aria-label')).not.toMatch(/Secret agent|Secret topic/);
    }
  });

  it('renders names and titles only when they are present in the authorized response', () => {
    renderView(
      result(
        status({
          item: item({
            agentName: 'Authorized agent',
            topicTitle: 'Authorized topic',
          }),
        }),
      ),
      false,
      { includeAgentName: true, includeTopicTitle: true },
    );
    fireEvent.click(screen.getByRole('button', { name: '1 topics need you' }));

    expect(screen.getByText('Authorized topic')).toBeTruthy();
    expect(screen.getByText('Authorized agent')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Authorized topic' })).toBeTruthy();
  });

  it('does not render private labels when a raw response reaches the view without permission', () => {
    renderView(
      result(
        status({
          item: item({
            agentName: 'Unexpected agent',
            topicTitle: 'Unexpected topic',
          }),
        }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '1 topics need you' }));

    expect(document.body.textContent).not.toContain('Unexpected agent');
    expect(document.body.textContent).not.toContain('Unexpected topic');
    for (const element of document.querySelectorAll('[aria-label]')) {
      expect(element.getAttribute('aria-label')).not.toMatch(/Unexpected agent|Unexpected topic/);
    }
  });

  it('does not offer a stale topic as a link after the snapshot expires', () => {
    renderView(
      result(status(), {
        connection: 'expired',
        isStale: true,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'desktopPet.status.expired' }));

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('desktopPet.connection.expired')).toBeTruthy();
  });

  it('supports keyboard movement, pointer dragging, reset and reduced motion', () => {
    const subscription = result(status());
    const { container, rerender } = renderView(subscription);
    const trigger = screen.getByRole('button', { name: '1 topics need you' });
    const root = trigger.parentElement!;
    const initialLeft = Number.parseFloat(root.style.left);

    fireEvent.keyDown(trigger, { key: 'ArrowLeft' });
    expect(Number.parseFloat(root.style.left)).toBe(initialLeft - 16);

    fireEvent.pointerDown(trigger, {
      button: 0,
      clientX: 200,
      clientY: 200,
      pointerId: 1,
      pointerType: 'mouse',
    });
    fireEvent.pointerMove(trigger, {
      clientX: 150,
      clientY: 180,
      pointerId: 1,
      pointerType: 'mouse',
    });
    fireEvent.pointerUp(trigger, {
      clientX: 150,
      clientY: 180,
      pointerId: 1,
      pointerType: 'mouse',
    });
    fireEvent.click(trigger);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'desktopPet.action.resetPosition' }));
    expect(Number.parseFloat(root.style.left)).toBe(initialLeft);

    rerender(
      <MemoryRouter>
        <DesktopPetView reducedMotion status={subscription} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-pet-reduced-motion="true"]')).toBeTruthy();
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      DESKTOP_PET_ANIMATIONS.waiting.poster,
    );
  });
});
