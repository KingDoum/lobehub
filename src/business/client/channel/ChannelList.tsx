/**
 * Fork note: upstream replaced the OSS Channel list with empty slots (lobehub/lobehub#24256).
 * This build restores the real implementation that still ships in this repository under
 * `@/features/Channels`.
 */
export { ChannelSection, default } from '@/features/Channels/ChannelList';
