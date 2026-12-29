import { and, eq, sql } from 'drizzle-orm';

import { channelMembers, users } from '../../schemas';
import type { Transaction } from '../../type';
import { channelMemberNicknameSql } from './nickname';

export const mentionRoster = (tx: Transaction, channelId: string) =>
  tx
    .select({
      actorType: channelMembers.actorType,
      id: channelMembers.id,
      name: sql<string>`coalesce(nullif(${channelMembers.name}, ''), ${channelMemberNicknameSql(channelMembers.channelId, channelMembers.userId)}, nullif(${users.fullName}, ''), ${users.username}, '')`,
    })
    .from(channelMembers)
    .leftJoin(users, eq(users.id, channelMembers.userId))
    .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.status, 'active')));
