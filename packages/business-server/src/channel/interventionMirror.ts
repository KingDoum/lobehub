/**
 * Follows the questions a run asks into the conversation it answers. Best-effort.
 *
 * Fork note: upstream replaced this with a no-op (lobehub/lobehub#24256); this build restores the
 * OSS implementation.
 */
export { mirrorInterventionsToChannel } from '@/server/services/channel/interventionAsk';
