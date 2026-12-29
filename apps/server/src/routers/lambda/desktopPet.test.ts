import { describe, expect, it } from 'vitest';

import { desktopPetRouter } from './desktopPet';

describe('desktopPetRouter.getStatus', () => {
  it('refuses an anonymous caller before opening a personal query', async () => {
    const caller = desktopPetRouter.createCaller({} as never);

    await expect(caller.getStatus()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('refuses a workspace request before opening a personal query', async () => {
    const caller = desktopPetRouter.createCaller({
      userId: 'viewer',
      workspaceId: 'workspace',
    } as never);

    await expect(caller.getStatus()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
