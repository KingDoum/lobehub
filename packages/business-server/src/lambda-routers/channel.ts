/**
 * Fork note: upstream replaced the OSS channel router with an empty one
 * (lobehub/lobehub#24256); this build restores the real router, following the same re-export
 * pattern as `./taskTemplate`.
 */
export { channelRouter } from '@/server/routers/lambda/channel';
