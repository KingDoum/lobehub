/**
 * Whether this build ships the collaboration channels client. It gates every channel entry
 * point (sidebar sections, routes, topic-manager sources) before the per-user feature flag.
 *
 * Fork note: the OSS build restores the Channel client that upstream moved to Cloud
 * (lobehub/lobehub#24256), so this build ships it.
 */
export const channelsAvailable: boolean = true;
