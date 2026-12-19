export type ProjectLearningCloseState = 'needs-evidence' | 'pending' | 'processed';

export const canEnqueueProjectLearningClose = (input: {
  initialRequestId?: string;
  stage: string;
}) => input.stage === 'done' && !!input.initialRequestId;

export const nextProjectLearningCloseState = (
  current: ProjectLearningCloseState,
  result: 'candidate' | 'checked-no-new' | 'extraction-failed',
): ProjectLearningCloseState => {
  if (current !== 'pending') return current;
  return result === 'extraction-failed' ? 'needs-evidence' : 'processed';
};
