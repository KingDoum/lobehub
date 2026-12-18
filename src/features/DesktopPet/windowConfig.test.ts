import { describe, expect, it } from 'vitest';

import { createDesktopPetWindowConfig, readDesktopPetWindowConfig } from './windowConfig';

describe('desktop pet window preferences', () => {
  it('carries the celebration switch into the Windows window config', () => {
    const disabled = createDesktopPetWindowConfig({
      allowCelebration: false,
      enabled: true,
      includeAgentName: false,
      includeTopicTitle: false,
    });
    const enabled = createDesktopPetWindowConfig({
      ...disabled,
      allowCelebration: true,
    });

    expect(disabled.allowCelebration).toBe(false);
    expect(enabled.allowCelebration).toBe(true);
  });

  it('round-trips all window preferences through the popup query', () => {
    const search = '?enabled=1&allowCelebration=0&includeAgentName=1&includeTopicTitle=0';

    expect(readDesktopPetWindowConfig(search)).toEqual({
      allowCelebration: false,
      enabled: true,
      includeAgentName: true,
      includeTopicTitle: false,
    });
  });
});
