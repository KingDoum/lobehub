// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn().mockResolvedValue({ enqueued: 1, skipped: 0 }),
  list: vi.fn(),
  publish: vi.fn().mockResolvedValue({ messageId: 'message-1' }),
  verify: vi.fn(),
}));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://example.org' } }));
vi.mock('@/libs/observability/traceparent', () => ({ injectActiveTraceHeaders: vi.fn() }));
vi.mock('@/libs/qstash', () => ({
  qstashClient: { publishJSON: mocks.publish },
  verifyQStashSignature: mocks.verify,
  workflowClient: {},
}));
vi.mock('@/database/server', () => ({ getServerDB: vi.fn() }));
vi.mock('@/server/services/agentSignal/services', () => ({
  createServerNightlyReviewScheduleService: () => ({
    dispatchNightlyReviewForUser: mocks.dispatch,
    listEligibleUsersPage: mocks.list,
  }),
}));
vi.mock('@/server/services/agentSignal/services/botRetro', () => ({ BotRetroService: class {} }));
vi.mock('@/server/workflows/agentSignal/run', () => ({ runAgentSignalWorkflow: vi.fn() }));
vi.mock('../qstashClient', () => ({ createWorkflowQstashClient: vi.fn() }));
vi.mock('./handlers/pruneSignals', () => ({ pruneSignals: vi.fn() }));
vi.mock('./handlers/scheduleNightlyReview', () => ({ scheduleNightlyReview: vi.fn() }));
vi.mock('@lobechat/observability-otel/modules/upstash-workflow', () => ({
  recordUpstashWorkflowEvent: vi.fn(),
  withOtelMetricsForUpstashWorkflows: (handler: unknown) => handler,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('authenticates Downstash JSON and dispatches one page through batch and user callbacks', async () => {
  vi.stubEnv('QSTASH_URL', 'http://downstash:8080/downstash');
  const { default: app } = await import('./index');
  const post = (path: string, body: unknown) =>
    app.request(path, { body: JSON.stringify(body), method: 'POST' });
  const page = '/paginate-nightly-review-users';
  const execute = '/execute-nightly-review-user';
  const payload = { requestedAt: '2026-05-03T18:30:00.000Z' };
  const user = { createdAt: new Date('2026-01-01'), id: 'user-1', timezone: 'Asia/Shanghai' };

  mocks.verify.mockResolvedValue(false);
  expect((await post(page, payload)).status).toBe(401);
  expect((await post(execute, { ...payload, user })).status).toBe(401);
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.dispatch).not.toHaveBeenCalled();

  mocks.verify.mockResolvedValue(true);
  mocks.list.mockResolvedValue({ users: [user] });
  expect((await post(page, payload)).status).toBe(200);
  const batch = mocks.publish.mock.calls[0][0];
  expect(batch.body.users[0].createdAt).toBe(user.createdAt.toISOString());
  expect((await post(page, batch.body)).status).toBe(200);
  const single = mocks.publish.mock.calls[1][0];
  expect(single.url).toContain(execute);
  expect((await post(execute, single.body)).status).toBe(200);
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
    requestedAt: new Date(payload.requestedAt),
    targetLimit: 20,
    user,
  });
});
