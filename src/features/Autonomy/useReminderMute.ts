import { useEffect, useState } from 'react';

export type MutePeriod = 'halfHour' | 'twoHours' | 'today' | 'resume';
export function muteDeadline(period: MutePeriod, now = Date.now()) {
  if (period === 'resume') return 0;
  if (period === 'today') return new Date(now).setHours(24, 0, 0, 0);
  return now + (period === 'halfHour' ? 30 : 120) * 60_000;
}

// 同一设备只存截止时间，按用户和空间隔离，不存审批内容。
export function useReminderMute(scope: string) {
  const key = `lobehub:approval-mute:${scope}`;
  const read = () => {
    try {
      return Number(localStorage.getItem(key)) || 0;
    } catch {
      return 0;
    }
  };
  const [slot, setSlot] = useState(() => ({ key, until: read() }));
  const until = slot.key === key ? slot.until : 0;
  useEffect(() => {
    const sync = () => {
      let value = 0;
      try {
        value = Number(localStorage.getItem(key)) || 0;
      } catch {
        return;
      }
      setSlot({ key, until: value });
    };
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === key) sync();
    };
    sync();
    window.addEventListener('storage', onStorage);
    window.addEventListener(key, sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(key, sync);
    };
  }, [key]);
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => setSlot({ key, until: 0 }), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [key, until]);
  return {
    until: until > Date.now() ? until : 0,
    mute: (period: MutePeriod) => {
      const deadline = muteDeadline(period);
      setSlot({ key, until: deadline });
      try {
        localStorage.setItem(key, String(deadline));
        window.dispatchEvent(new Event(key));
      } catch {
        /* 禁用存储时仅当前页面生效。 */
      }
    },
  };
}
