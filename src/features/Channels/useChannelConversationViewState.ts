import { useCallback, useEffect, useRef, useState } from 'react';

import {
  channelViewStateKey,
  readChannelViewState,
  rememberChannelViewState,
} from './channelViewState';

/**
 * Reading state for one Channel conversation entry. Pagination is part of the snapshot: restoring
 * only scrollTop after the historical page was replaced by the latest page would land in the
 * wrong messages.
 */
export const useChannelConversationViewState = ({
  channelId,
  historyKey,
  scope,
  threadId,
}: {
  channelId: string;
  historyKey: string;
  scope: string;
  threadId?: string | null;
}) => {
  const viewStateKey = channelViewStateKey({
    channelId,
    historyKey,
    scope,
    surface: 'channel',
    threadId: threadId ?? 'main',
  });
  const saved = readChannelViewState(viewStateKey);
  const [before, setBeforeState] = useState<number | undefined>(saved?.before);
  const initialScrollTop = useRef(saved?.scrollTop);
  const lastScrollTop = useRef(saved?.scrollTop ?? 0);
  const restoredScroll = useRef(saved?.scrollTop === undefined);
  const followLatest = useRef(saved?.scrollTop === undefined);

  useEffect(
    () => () => {
      rememberChannelViewState(viewStateKey, { scrollTop: lastScrollTop.current });
    },
    [viewStateKey],
  );

  const setBefore = useCallback(
    (value: number | undefined) => {
      setBeforeState(value);
      rememberChannelViewState(viewStateKey, { before: value });
    },
    [viewStateKey],
  );

  const rememberScroll = useCallback(
    (scrollTop: number) => {
      lastScrollTop.current = scrollTop;
      rememberChannelViewState(viewStateKey, { scrollTop });
    },
    [viewStateKey],
  );

  const hasPendingScrollRestore = useCallback(
    () => initialScrollTop.current !== undefined && !restoredScroll.current,
    [],
  );

  const restoreScroll = useCallback(
    (feed: HTMLElement) => {
      const target = initialScrollTop.current;
      if (target === undefined || restoredScroll.current) return false;

      feed.scrollTop = Math.min(target, Math.max(0, feed.scrollHeight - feed.clientHeight));
      lastScrollTop.current = feed.scrollTop;
      rememberChannelViewState(viewStateKey, { scrollTop: feed.scrollTop });
      restoredScroll.current = true;
      initialScrollTop.current = undefined;
      return true;
    },
    [viewStateKey],
  );

  const setFollowLatest = useCallback((value: boolean) => {
    followLatest.current = value;
  }, []);
  const shouldFollowLatest = useCallback(() => followLatest.current, []);

  return {
    before,
    hasPendingScrollRestore,
    rememberScroll,
    restoreScroll,
    setBefore,
    setFollowLatest,
    shouldFollowLatest,
    viewStateKey,
  };
};
