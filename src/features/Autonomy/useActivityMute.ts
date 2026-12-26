import { useEffect, useState } from 'react';

import type { ExecutionList } from '@/services/autonomy';

import { muteDeadline, type MutePeriod } from './useReminderMute';

type Item = ExecutionList['items'][number];
export type ActivityPeriod = MutePeriod | 'ignore';
type Marks = Record<string, { revision: Item['revision']; until: number }>;

function read(key: string): Marks {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* Session only when storage is unavailable. */
  }
  return {};
}

export function useActivityMute(scope: string, items: Item[]) {
  const key = `lobehub:activity-mute:${scope}`;
  const [slot, setSlot] = useState(() => ({ key, marks: read(key) }));
  const marks = slot.key === key ? slot.marks : read(key);
  useEffect(() => {
    const sync = () => setSlot({ key, marks: read(key) });
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key === key) sync();
    };
    sync();
    window.addEventListener('storage', storage);
    window.addEventListener(key, sync);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener(key, sync);
    };
  }, [key]);
  const now = Date.now();
  const visible: Item[] = [],
    hidden: Item[] = [];
  let next = Infinity;
  for (const item of items) {
    const mark = marks[item.id];
    if (mark && mark.revision === item.revision && (mark.until === -1 || mark.until > now)) {
      hidden.push(item);
      if (mark.until > now) next = Math.min(next, mark.until);
    } else visible.push(item);
  }
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setSlot({ key, marks }), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [key, marks, next]);
  useEffect(() => {
    if (slot.key !== key) return;
    const revisions = new Map(items.map((item) => [item.id, item.revision]));
    const valid = Object.entries(marks).filter(
      ([id, mark]) =>
        mark &&
        (mark.until === -1 || mark.until > now) &&
        (!revisions.has(id) || revisions.get(id) === mark.revision),
    );
    // Keep hidden items outside this page, but bound old history per account.
    if (valid.length === Object.keys(marks).length && valid.length <= 1000) return;
    const cleaned = Object.fromEntries(valid.slice(-1000));
    setSlot({ key, marks: cleaned });
    try {
      localStorage.setItem(key, JSON.stringify(cleaned));
    } catch {
      /* Session only. */
    }
  }, [items, key, marks, now, slot.key]);
  function update(rows: Item[], period: ActivityPeriod) {
    const updated = { ...marks };
    const until = period === 'ignore' ? -1 : muteDeadline(period);
    for (const { id, revision } of rows) {
      if (period === 'resume') delete updated[id];
      else updated[id] = { revision, until };
    }
    setSlot({ key, marks: updated });
    try {
      localStorage.setItem(key, JSON.stringify(updated));
      window.dispatchEvent(new Event(key));
    } catch {
      /* Keep in memory. */
    }
  }
  return { visible, hidden, update };
}
