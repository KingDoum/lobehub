import { ChannelIdentifier } from '@lobechat/builtin-tool-channel';
import { ChannelExecutionRuntime } from '@lobechat/builtin-tool-channel/executionRuntime';

import { ChannelHistoryRepository } from '@/database/repositories/channel';
import { ChannelHistoryService } from '@/server/services/channel/ChannelHistoryService';
import { ChannelMessagingService } from '@/server/services/channel/ChannelMessagingService';
import { ChannelPostService } from '@/server/services/channel/ChannelPostService';
import { ChannelThreadService } from '@/server/services/channel/ChannelThreadService';

import type { ServerRuntimeRegistration } from './types';

export const channelRuntime: ServerRuntimeRegistration = {
  identifier: ChannelIdentifier,
  factory: (context) => {
    if (!context.serverDB || !context.userId || !context.operationId)
      throw new Error('Channel history requires an authenticated running operation');
    const { toolCallId } = context;
    const messaging = new ChannelMessagingService(
      context.serverDB,
      context.userId,
      context.operationId,
      context.workspaceId,
    );
    const history = new ChannelHistoryService(
      context.serverDB,
      context.userId,
      context.operationId,
      context.workspaceId,
    );
    /**
     * The run that closes a discussion may only read and summarise. Opening another Thread,
     * posting elsewhere, asking another Agent or inviting an expert would start a new
     * discussion and walk around the budget that just ran out, so those tools refuse here —
     * the one place every Channel run passes through — instead of in each service.
     */
    const closing = new ChannelHistoryRepository(
      context.serverDB,
      context.userId,
      context.workspaceId,
    );
    const refuseWhileClosing = async (api: string) => {
      if ((await closing.runDiscussionMode(context.operationId!)) !== 'wrapup') return;
      throw new Error(
        `lobe-channel.${api} is unavailable while this run closes a discussion: summarise what the discussion reached instead of starting another one`,
      );
    };
    return new ChannelExecutionRuntime(
      {
        react: history.react,
        readMessage: history.readMessage,
        readMessages: history.readMessages,
        requestDecisions: async (params) => {
          if (!toolCallId) throw new Error('Decision cards require a tool call id');
          return history.requestDecisions(params, toolCallId);
        },
        requestConnector: (params) => {
          // The tool call id keys the card, so a retried call returns the card it already posted.
          if (!toolCallId) throw new Error('Asking for a connector requires a tool call id');
          return history.requestConnector(params, toolCallId);
        },
      },
      {
        inviteAgent: async (params) => {
          await refuseWhileClosing('inviteAgent');
          return messaging.inviteAgent(params);
        },
        listChannels: messaging.listChannels,
        sendMessage: async (params) => {
          // The tool call id keys the post, so a retried call returns what it already sent.
          if (!toolCallId) throw new Error('Sending a Channel message requires a tool call id');
          await refuseWhileClosing('sendMessage');
          return messaging.sendMessage(params, toolCallId);
        },
      },
      (() => {
        const threads = new ChannelThreadService(
          context.serverDB,
          context.userId,
          context.operationId,
          context.workspaceId,
        );
        // The tool call id keys every post, so a retried call returns what it already did.
        const keyed = () => {
          if (!toolCallId) throw new Error('Acting on a Thread requires a tool call id');
          return toolCallId;
        };
        return {
          createThread: async (params) => {
            await refuseWhileClosing('createThread');
            return threads.createThread(params, keyed());
          },
          listThreads: threads.listThreads,
          steerThread: async (params) => {
            await refuseWhileClosing('steerThread');
            return threads.steerThread(params, keyed());
          },
          stopThread: threads.stopThread,
          unwatchThreads: threads.unwatchThreads,
          watchThreads: async (params) => {
            await refuseWhileClosing('watchThreads');
            return threads.watchThreads(params, keyed());
          },
        };
      })(),
      (() => {
        const posts = new ChannelPostService(
          context.serverDB,
          context.userId,
          context.operationId,
          context.workspaceId,
        );
        return {
          postMessage: async (params) => {
            // The tool call id keys the post, so a retried call returns what it already posted.
            if (!toolCallId) throw new Error('Posting a Channel message requires a tool call id');
            await refuseWhileClosing('postMessage');
            return posts.postMessage(params, toolCallId);
          },
        };
      })(),
    );
  },
};
