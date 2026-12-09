/**
 * Gotify delivery channel for self-hosted deployments.
 *
 * Upstream OSS leaves every notification hook in this package as an empty
 * stub (`Cloud overrides this module; OSS deliberately performs no external
 * side effect`). This module provides the OSS-side delivery outlet those
 * stubs call into.
 *
 * Design constraints:
 * - Silently no-ops unless `GOTIFY_URL` and `GOTIFY_TOKEN` are both set, so an
 *   unconfigured deployment behaves exactly like upstream.
 * - Never rejects. Callers await this on the agent-run completion path, where a
 *   rejected promise would pollute the main flow.
 * - Quiet period: the same `dedupeKey` is delivered at most once per
 *   `GOTIFY_QUIET_MS` (default 30s), absorbing retries and duplicate hooks.
 */

/** Default quiet period per dedupe key, in milliseconds. */
const DEFAULT_QUIET_MS = 30_000;

/** Default per-request timeout, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 8000;

/** Map size that triggers a sweep of expired dedupe entries. */
const DEDUPE_SWEEP_THRESHOLD = 500;

/** dedupeKey -> timestamp of the last delivery attempt. */
const lastDeliveredAt = new Map<string, number>();

export interface GotifyNotification {
  /** Dedupe key; defaults to `title`. Repeats within the quiet period are dropped. */
  dedupeKey?: string;
  /** Notification body. */
  message: string;
  /** Gotify priority (0-10). Defaults to 0. */
  priority?: number;
  /** Notification title. */
  title: string;
  /** Optional click-through URL, emitted as a Gotify client action. */
  url?: string;
}

/**
 * Whether this deployment has a usable push configuration (ntfy or Gotify).
 * Both channels feed the same notification hooks, so "configured" means either.
 */
export const isGotifyConfigured = (): boolean =>
  Boolean(
    (process.env.NTFY_URL && process.env.NTFY_TOKEN) ||
      (process.env.GOTIFY_URL && process.env.GOTIFY_TOKEN),
  );

/** Renders a duration in milliseconds as a short human label, or nothing when unknown. */
export const formatDuration = (duration: number | undefined): string | undefined => {
  if (duration === undefined) return undefined;

  const totalSeconds = Math.max(0, Math.round(duration / 1000));
  const minutes = Math.floor(totalSeconds / 60);

  return minutes === 0 ? `⏱ ${totalSeconds}s` : `⏱ ${minutes}m ${totalSeconds % 60}s`;
};

/** Reads a non-negative numeric env var, falling back when unset or invalid. */
const readNonNegativeNumber = (raw: string | undefined, fallback: number): number => {
  if (raw === undefined || raw === '') return fallback;

  const parsed = Number(raw);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const quietPeriodMs = (): number =>
  readNonNegativeNumber(process.env.GOTIFY_QUIET_MS, DEFAULT_QUIET_MS);

/**
 * Records the delivery attempt and reports whether the quiet period says to
 * skip it. A quiet period of `0` disables dedupe entirely.
 */
const shouldSkipByQuietPeriod = (dedupeKey: string): boolean => {
  const quietMs = quietPeriodMs();

  if (quietMs === 0) return false;

  const now = Date.now();
  const previous = lastDeliveredAt.get(dedupeKey);

  if (previous !== undefined && now - previous < quietMs) return true;

  lastDeliveredAt.set(dedupeKey, now);

  // Keep the map from growing without bound on a long-lived process.
  if (lastDeliveredAt.size > DEDUPE_SWEEP_THRESHOLD) {
    for (const [key, at] of lastDeliveredAt) {
      if (now - at >= quietMs) lastDeliveredAt.delete(key);
    }
  }

  return false;
};

/** Whether this deployment has a usable ntfy configuration. */
export const isNtfyConfigured = (): boolean =>
  Boolean(process.env.NTFY_URL && process.env.NTFY_TOKEN);

/**
 * ntfy uses a 1-5 priority scale; Gotify uses 0-10. Map into the ntfy range so
 * existing call sites can keep passing Gotify-style values.
 */
const toNtfyPriority = (priority: number | undefined): number => {
  if (priority === undefined) return 3;
  if (priority >= 8) return 5;
  if (priority >= 6) return 4;
  if (priority >= 3) return 3;
  if (priority >= 1) return 2;
  return 1;
};

/** Delivers one notification through ntfy (native POST, no bridge involved). */
const sendNtfy = async (
  notification: GotifyNotification,
  baseUrl: string,
  token: string,
  timeoutMs: number,
): Promise<void> => {
  const payload: Record<string, unknown> = {
    message: notification.message,
    priority: toNtfyPriority(notification.priority),
    title: notification.title,
    topic: process.env.NTFY_TOPIC || 'gotify',
  };

  if (notification.url) payload.click = notification.url;

  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/`, {
    body: JSON.stringify(payload),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    console.warn(`[ntfy] delivery failed with HTTP ${response.status}`);
  }
};

/** Delivers one notification through Gotify (kept as a fallback channel). */
const sendGotify = async (
  notification: GotifyNotification,
  baseUrl: string,
  token: string,
  timeoutMs: number,
): Promise<void> => {
  const payload: Record<string, unknown> = {
    message: notification.message,
    priority: notification.priority ?? 0,
    title: notification.title,
  };

  if (notification.url) {
    payload.extras = {
      'client::display': { contentType: 'text/markdown' },
      'client::notification': { click: { url: notification.url } },
    };
  }

  const response = await fetch(
    `${baseUrl.replace(/\/+$/, '')}/message?token=${encodeURIComponent(token)}`,
    {
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
    },
  );

  if (!response.ok) {
    console.warn(`[gotify] delivery failed with HTTP ${response.status}`);
  }
};

/**
 * Delivers one notification.
 *
 * Channel order: **ntfy first**, then Gotify as a fallback. ntfy is the
 * self-hosted primary channel since 2026-12-09 (native HTTP, no polling
 * bridge); Gotify stays available for deployments that never migrated.
 *
 * Resolves regardless of outcome: unconfigured deployments return immediately,
 * and delivery failures are logged and swallowed.
 */
export const sendGotifyNotification = async (notification: GotifyNotification): Promise<void> => {
  const ntfyUrl = process.env.NTFY_URL;
  const ntfyToken = process.env.NTFY_TOKEN;
  const gotifyUrl = process.env.GOTIFY_URL;
  const gotifyToken = process.env.GOTIFY_TOKEN;

  const useNtfy = Boolean(ntfyUrl && ntfyToken);
  if (!useNtfy && !(gotifyUrl && gotifyToken)) return;

  if (shouldSkipByQuietPeriod(notification.dedupeKey ?? notification.title)) return;

  const timeoutMs = readNonNegativeNumber(process.env.GOTIFY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);

  try {
    if (useNtfy) {
      await sendNtfy(notification, ntfyUrl as string, ntfyToken as string, timeoutMs);
      return;
    }
    await sendGotify(notification, gotifyUrl as string, gotifyToken as string, timeoutMs);
  } catch (error) {
    console.warn('[notify] delivery error:', error instanceof Error ? error.message : error);
  }
};
