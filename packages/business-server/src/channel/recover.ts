/**
 * Bounded recovery of collaboration channel work, invoked by the runtime recovery sweep.
 *
 * Fork note: upstream replaced this with a no-op (lobehub/lobehub#24256); this build restores the
 * OSS implementation.
 */
export { recoverChannels } from '@/server/services/channel/recover';
