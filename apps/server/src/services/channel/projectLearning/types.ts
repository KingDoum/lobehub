export type ProjectLearningSearchStatus =
  'denied' | 'hit' | 'invalid' | 'no-hit' | 'timeout' | 'unavailable' | 'version-invalid';

export interface ProjectLearningScope {
  channelId: string;
  initialRequestId: string;
  ownerUserId?: string | null;
  threadId: string;
  workspaceId?: string;
}

export interface ProjectLearningReader {
  agentId: string;
  memberId: string;
  userId: string;
}

export interface ProjectExperienceHit {
  applicability: string;
  checks: string[];
  exclusions: string;
  id: string;
  source: string;
  summary: string;
  version: string;
}

export interface ProjectLearningSearchResult {
  hits: ProjectExperienceHit[];
  knowledgeVersion?: string;
  readerAgentId: string;
  scopeKey: string;
  status: ProjectLearningSearchStatus;
}

/**
 * The adapter receives the reader's own identity. It must use that identity for authorization
 * and may not substitute a service account or a wider personal library.
 */
export interface ProjectLearningSearchAdapter {
  search: (input: {
    principal: ProjectLearningReader;
    query: {
      failures: string[];
      goal: string;
      modules: string[];
    };
    scope: ProjectLearningScope;
    signal: AbortSignal;
  }) => Promise<ProjectLearningSearchResult>;
}
