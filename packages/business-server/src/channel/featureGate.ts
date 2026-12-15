/**
 * Whether collaboration channels are available to this user.
 *
 * Fork note: upstream replaced this with a default that always answers `false`
 * (lobehub/lobehub#24256); this build restores the OSS feature gate.
 */
export { assertChannelEnabled, isChannelEnabled } from '@/server/services/channel/featureGate';
