import { withOtelMetricsForUpstashWorkflows } from '@lobechat/observability-otel/modules/upstash-workflow';
import type { WorkflowContext } from '@upstash/workflow';
import { serve } from '@upstash/workflow/hono';
import { Hono } from 'hono';

import { usesNightlyDownstash } from '@/server/workflows/agentSignal/nightlyReview';
import { runAgentSignalWorkflow } from '@/server/workflows/agentSignal/run';
import type { AgentSignalWorkflowRunPayload } from '@/server/workflows/agentSignal/types';

import { qstashAuth } from '../middlewares/qstashAuth';
import { createWorkflowQstashClient } from '../qstashClient';
import { pruneSignals } from './handlers/pruneSignals';
import { scheduleNightlyReview } from './handlers/scheduleNightlyReview';
import {
  executeNightlyReviewUser,
  executeNightlyReviewUserOptions,
  paginateNightlyReviewUsers,
  paginateNightlyReviewUsersOptions,
} from './workflows/nightlyReview';

const app = new Hono();

app.post('/cron-hourly-nightly-self-review', qstashAuth(), scheduleNightlyReview);

app.post('/prune-signals', qstashAuth(), pruneSignals);

if (usesNightlyDownstash()) {
  // Each signed message owns one page, batch or user. Retries repeat the whole message.
  const run: WorkflowContext<unknown>['run'] = async (_name, step) => {
    const result = await step();

    // Match the SDK's Date -> ISO conversion at step boundaries.
    return result === undefined ? result : JSON.parse(JSON.stringify(result));
  };

  app.post('/paginate-nightly-review-users', qstashAuth(), async (c) => {
    const result = await paginateNightlyReviewUsers({ requestPayload: await c.req.json(), run });

    return c.json(result, result.success ? 200 : 400);
  });
  app.post('/execute-nightly-review-user', qstashAuth(), async (c) => {
    const result = await executeNightlyReviewUser({ requestPayload: await c.req.json(), run });

    return c.json(result, result.success ? 200 : 400);
  });
} else {
  app.post(
    '/paginate-nightly-review-users',
    serve(
      withOtelMetricsForUpstashWorkflows(paginateNightlyReviewUsers, {
        url: '/api/workflows/agent-signal/paginate-nightly-review-users',
      }),
      {
        ...paginateNightlyReviewUsersOptions,
        qstashClient: createWorkflowQstashClient(),
      },
    ),
  );

  app.post(
    '/execute-nightly-review-user',
    serve(
      withOtelMetricsForUpstashWorkflows(executeNightlyReviewUser, {
        url: '/api/workflows/agent-signal/execute-nightly-review-user',
      }),
      {
        ...executeNightlyReviewUserOptions,
        qstashClient: createWorkflowQstashClient(),
      },
    ),
  );
}

app.post(
  '/run',
  serve<AgentSignalWorkflowRunPayload>(
    withOtelMetricsForUpstashWorkflows((context) => runAgentSignalWorkflow(context), {
      url: '/api/workflows/agent-signal/run',
    }),
    {
      qstashClient: createWorkflowQstashClient(),
    },
  ),
);

export default app;
