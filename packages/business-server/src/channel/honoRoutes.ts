import type { Hono } from 'hono';

import {
  channelAdvance,
  channelCallback,
  channelWatchReport,
} from '@/server/router-hono/agent/handlers/channel';
import { qstashAuth } from '@/server/router-hono/agent/middlewares/qstashAuth';

/**
 * Registers the collaboration channel callbacks on the `/api/agent` app.
 *
 * Fork note: upstream replaced this with a default that registers nothing
 * (lobehub/lobehub#24256); this build restores the OSS routes.
 */
export const registerChannelRoutes = (app: Hono<any, any, any>): void => {
  app.post('/channel/advance', qstashAuth(), channelAdvance);
  app.post('/channel/watch-report', qstashAuth(), channelWatchReport);
  app.post('/webhooks/channel-callback', qstashAuth(), channelCallback);
};
