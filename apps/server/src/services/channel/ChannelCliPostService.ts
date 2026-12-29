import type { ChannelCliPosted, ChannelCliPostParams } from '@lobechat/types';
import { CHANNEL_LIMITS } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';

import {
  ChannelError,
  ChannelHistoryRepository,
  ChannelRepository,
} from '@/database/repositories/channel';
import { findSharedChannelAgent } from '@/database/repositories/channel/agent';
import { requirePeerRelation } from '@/database/repositories/channel/peer';
import { postOwnedAgentMessage } from '@/database/repositories/channel/post';
import { findChannelRunRequester } from '@/database/repositories/channel/runRequester';
import { agentOperations, agents, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { agentUsableByWhere } from '@/database/utils/agent-access';

import { channelUrl } from './channelUrl';
import { channelContacts } from './contacts';
import { assertChannelEnabled } from './featureGate';
import { notifyChannelMentions } from './mention';
import { notifyChannel } from './notify';

type Post = ChannelCliPostParams & { requestKey: string };

/** CLI text posts outside a normal Channel reply. Never borrow a device owner's identity. */
export class ChannelCliPostService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  private get scope() {
    return { userId: this.userId, workspaceId: this.workspaceId };
  }

  topic = async (operationId: string, input: Post) => {
    const [operation] = await this.db
      .select({ agentId: agentOperations.agentId })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, operationId),
          eq(agentOperations.userId, this.userId),
          eq(agentOperations.status, 'running'),
          this.workspaceId
            ? eq(agentOperations.workspaceId, this.workspaceId)
            : isNull(agentOperations.workspaceId),
        ),
      );
    if (!operation?.agentId || input.progress)
      throw new ChannelError('FORBIDDEN', 'A Topic can only post as its own active Agent');
    return this.owned(operation.agentId, input, operationId);
  };

  visitor = async (operationId: string, input: Post) => {
    await assertChannelEnabled(this.userId);
    if (input.userId !== 'owner' || input.channelId || input.threadId || input.progress)
      throw new ChannelError('FORBIDDEN', 'A visitor may only contact the Agent owner');
    const run = await new ChannelHistoryRepository(
      this.db,
      this.userId,
      this.workspaceId,
    ).currentRun(operationId, { allowShared: true, requireVisitor: true });
    const visitor = await findChannelRunRequester(
      this.db,
      run.channelId,
      run.manifest.requesterMemberId,
    );
    const agentId = run.manifest.self.agentId;
    if (!visitor || visitor.userId === this.userId)
      throw new ChannelError('FORBIDDEN', 'Visitor access is no longer active');
    const result = await this.owned(agentId, input, operationId, visitor);
    // Do not disclose the owner's private conversation identifiers to the visitor.
    return {
      channelId: run.channelId,
      channelTitle: 'Owner',
      messageId: result.messageId,
      threadId: null,
    };
  };

  owned = async (
    agentId: string,
    input: Post,
    operationId?: string,
    visitor?: { name: string; userId: string },
  ): Promise<ChannelCliPosted> => {
    await assertChannelEnabled(this.userId);
    const { channelId, content, requestKey, threadId } = input;
    const key = JSON.stringify([operationId ?? null, requestKey]);
    if (input.userId) {
      const personId = input.userId === 'owner' ? this.userId : input.userId;
      const [agent] = await this.db
        .select({ name: agents.name, title: agents.title })
        .from(agents)
        .where(and(eq(agents.userId, this.userId), agentUsableByWhere(agentId, this.scope)));
      if (!agent) throw new ChannelError('NOT_FOUND', 'Agent not found');
      const self = personId === this.userId;
      if (!self)
        await this.db.transaction((tx) =>
          requirePeerRelation(tx, channelContacts, this.workspaceId ?? null, this.userId, personId),
        );
      const [usable] = await this.db
        .select({ id: agents.id })
        .from(agents)
        .where(agentUsableByWhere(agentId, { userId: personId, workspaceId: this.workspaceId }));
      const admitted = usable || (await findSharedChannelAgent(this.db, personId, agentId));
      const person = new ChannelRepository(this.db, personId, this.workspaceId, channelContacts);
      const existing = await person.findDirectAccess(agentId);
      if (existing?.channel.isDeleted)
        throw new ChannelError('CONFLICT', 'Conversation is in the trash');
      const access =
        existing ??
        (await person.create({
          agentConfig: {},
          agentId,
          sharedAgent: true,
          openedByOwnerId: this.userId,
          title: (agent.name || agent.title || 'Agent').slice(0, CHANNEL_LIMITS.titleLength),
        }));
      const [sender] = self
        ? []
        : await this.db
            .select({ name: users.fullName, username: users.username })
            .from(users)
            .where(eq(users.id, this.userId));
      const postedFor =
        visitor ??
        (!self ? { name: sender?.name || sender?.username || '', userId: this.userId } : undefined);
      const id = access.channel.id;
      const message = await person.write(id, async (tx, { channel }) => {
        if (channel.agentId !== agentId || channel.userId !== personId)
          throw new ChannelError('NOT_FOUND', 'Conversation not found');
        if (!self)
          await requirePeerRelation(
            tx,
            channelContacts,
            this.workspaceId ?? null,
            this.userId,
            personId,
          );
        return postOwnedAgentMessage(
          tx,
          channel,
          this.userId,
          { agentId, content, requestKey: `person:${key}` },
          { operationId, postedFor },
        );
      });
      await notifyChannel(this.db, id);
      return {
        ...(!admitted && { awaitingApproval: true }),
        channelId: id,
        channelTitle: access.channel.title,
        messageId: message.id,
        threadId: null,
        person: (await findChannelRunRequester(this.db, id, access.member.id))?.name ?? '',
        ...(self &&
          !visitor && { url: await channelUrl(this.db, this.scope, id, access.channel.projectId) }),
      };
    }
    if (!channelId) throw new ChannelError('BAD_REQUEST', 'Specify a Channel or person');
    const channels = new ChannelRepository(this.db, this.userId, this.workspaceId, channelContacts);
    const access = await channels.findAccess(channelId);
    if (!access) throw new ChannelError('NOT_FOUND', 'Channel not found');
    const message = await channels.postAsAgent(channelId, {
      agentId,
      content,
      requestKey: key,
      threadId,
    });
    await notifyChannel(this.db, channelId);
    return {
      channelId,
      channelTitle: access.channel.title,
      messageId: message.id,
      threadId: message.threadId,
      url: await channelUrl(this.db, this.scope, channelId, access.channel.projectId),
    };
  };

  progress = async (operationId: string, input: Post & { progress: 'action' | 'update' }) => {
    await assertChannelEnabled(this.userId);
    const history = new ChannelHistoryRepository(this.db, this.userId, this.workspaceId);
    const { channel, message, requesterId } = await history.postProgress(
      operationId,
      input.content,
      input.progress,
      input.requestKey,
    );
    await notifyChannel(this.db, channel.id);
    if (message.metadata?.progress === 'action')
      notifyChannelMentions(
        this.db,
        { ...this.scope, includeActor: true },
        { channelId: channel.id, id: message.id, mentions: [requesterId] },
      );
    return {
      channelId: channel.id,
      channelTitle: channel.title,
      messageId: message.id,
      threadId: message.threadId,
      url: await channelUrl(this.db, this.scope, channel.id, channel.projectId),
    };
  };
}
