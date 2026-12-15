/** An Agent adding or removing its own reaction on a message of its current conversation. */
export interface ChannelReactParams {
  emoji: string;
  messageId: string;
  /** The Thread `readMessages({ threadId })` returned the message from. */
  threadId?: string;
}

export interface ChannelReacted {
  added: boolean;
  emoji: string;
  messageId: string;
}

// ---------------------------------------------------------------------------
// fork: 上游 v2.3.8 起把这些 Channel/类型契约移出 OSS，本部署恢复的 Channel 实现仍在用；
// 按 v2.3.7 原名原样保留。上游若改名，两条并存不影响。
// ---------------------------------------------------------------------------
export interface ChannelMessageReaction {
  count: number;
  /** A Unicode emoji. */
  emoji: string;
  /** People and Agents alike, by their member in the Channel. */
  memberIds: string[];
}
