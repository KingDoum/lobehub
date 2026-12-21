// Budget limits, failed reviews and uncertain outcomes also have status 'decision'.
export const needsAuthorization = (state: {
  status: string;
  decisionMode?: string;
  reason: string;
}) =>
  state.status === 'decision' &&
  (state.decisionMode === 'tool' ||
    state.reason === 'approval required' ||
    state.reason === 'The failure requires authorization or human input.');
