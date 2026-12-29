import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCodexSkillContext } from './codexSkills';

const mocks = vi.hoisted(() => ({
  findAll: vi.fn(),
}));

vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: class {
    findAll = mocks.findAll;
  },
}));

const skill = (identifier: string, id = `skl_${identifier}`) => ({
  content: 'SKILL BODY MUST NOT ENTER THE CATALOG',
  description: `Description for ${identifier}`,
  id,
  identifier,
  name: `Name for ${identifier}`,
});

describe('buildCodexSkillContext', () => {
  beforeEach(() => {
    mocks.findAll.mockReset();
  });

  it('lists selected, auto and currently pinned skills, excludes disabled skills and never includes bodies', async () => {
    mocks.findAll.mockResolvedValue({
      data: [
        skill('auto'),
        skill('selected'),
        skill('disabled'),
        skill('pinned-only'),
        skill('unconfigured'),
      ],
    });

    const context = await buildCodexSkillContext(
      { db: {}, userId: 'user', workspaceId: 'workspace' } as never,
      [
        { identifier: 'auto', mode: 'auto' },
        { identifier: 'disabled', mode: 'disabled' },
        { identifier: 'pinned-only', mode: 'pinned' },
      ],
      ['selected', 'disabled'],
    );

    expect(context).toContain('skl_auto');
    expect(context).toContain('skl_selected');
    // This implementation normalizes any non-disabled plugin entry to the library auto mode.
    expect(context).toContain('skl_pinned-only');
    expect(context).not.toMatch(/skl_disabled|skl_unconfigured|SKILL BODY/);
  });

  it('keeps explicit selections first and truncates the catalog to 40 entries', async () => {
    const entries = Array.from({ length: 45 }, (_, index) => skill(`auto-${index}`));
    mocks.findAll.mockResolvedValue({
      data: [...entries, skill('selected')],
    });

    const context = await buildCodexSkillContext(
      { db: {}, userId: 'user' } as never,
      entries.map(({ identifier }) => ({ identifier, mode: 'auto' as const })),
      ['selected'],
    );
    const catalog = JSON.parse(context!.match(/<lobehub_skills>(.*)<\/lobehub_skills>/s)![1]);

    expect(catalog).toHaveLength(40);
    expect(catalog[0]).toMatchObject({ id: 'skl_selected', selected: true });
    expect(catalog[1]).toMatchObject({ id: 'skl_auto-0', selected: false });
    expect(catalog.some(({ id }: { id: string }) => id === 'skl_auto-39')).toBe(false);
  });
});
