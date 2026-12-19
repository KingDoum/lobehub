import { describe, expect, it } from 'vitest';

import { criteriaFor } from './index';

describe('autonomy review criteria', () => {
  it('creates task-specific, versionable criteria', () => {
    const criteria = criteriaFor('Build and deploy the app, then run tests');

    expect(criteria.map(({ id }) => id)).toEqual([
      'goal-delivered',
      'result-verified',
      'tests-passed',
      'build-passed',
      'deployment-verified',
    ]);
    expect(criteria.every(({ required }) => required)).toBe(true);
  });
});
