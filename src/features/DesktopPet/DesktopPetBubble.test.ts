import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useDesktopPetMessage } from './DesktopPetBubble';
import type { DesktopPetSubscriptionResult } from './useDesktopPetStatus';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { index?: number }) =>
      key === 'desktopPet.topic.anonymous' ? `Topic #${values?.index}` : key,
  }),
}));

it('reserves both bubble lines for running topics before assistant statistics', () => {
  const status = {
    connection: 'ready',
    isStale: false,
    data: {
      summary: { running: 2, waitingForHuman: 0, autonomy: { agents: 1, waiting: 0, reworks: 0 } },
      topics: [
        { item: { activity: 'running', topicTitle: 'Build' } },
        { item: { activity: 'running', topicTitle: null } },
      ],
    },
  } as DesktopPetSubscriptionResult;
  const { result, rerender } = renderHook(
    (enabled: boolean) => useDesktopPetMessage(status, enabled),
    { initialProps: true },
  );
  expect(result.current.titles.slice(0, 2)).toEqual(['Build', 'Topic #2']);
  expect(result.current.label).toContain('autonomy.pet');
  rerender(false);
  expect(result.current.label).not.toMatch(/Build|Topic #2/);
});

it('keeps the approval link aligned with its title while summarizing other work', () => {
  const status = {
    connection: 'ready',
    data: {
      summary: { waitingForHuman: 1, running: 2 },
      topics: [
        { item: { activity: 'waitingForHuman', topicId: 'approval', topicTitle: 'Review' } },
        { item: { activity: 'running', topicId: 'work', topicTitle: 'Build' } },
      ],
    },
  } as DesktopPetSubscriptionResult;
  const { result } = renderHook(() => useDesktopPetMessage(status, true));
  expect(result.current.titles).toEqual(['Review', 'desktopPet.status.alsoRunning']);
  expect(result.current.links.map((item) => item.topicId)).toEqual(['approval']);
});
