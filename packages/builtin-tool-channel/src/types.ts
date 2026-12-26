export interface ChannelInviteParams {
  agentId: string;
  question: string;
  reason: string;
}

export const ChannelIdentifier = 'lobe-channel';
export const ChannelApiName = {
  addReaction: 'addReaction',
  askUser: 'askUser',
  createThread: 'createThread',
  inviteAgent: 'inviteAgent',
  listChannels: 'listChannels',
  listPeople: 'listPeople',
  listThreads: 'listThreads',
  messagePerson: 'messagePerson',
  postMessage: 'postMessage',
  readMessage: 'readMessage',
  readMessages: 'readMessages',
  removeReaction: 'removeReaction',
  requestDecisions: 'requestDecisions',
  requestConnector: 'requestConnector',
  sendMessage: 'sendMessage',
  steerThread: 'steerThread',
  stopThread: 'stopThread',
  unwatchThreads: 'unwatchThreads',
  watchThreads: 'watchThreads',
} as const;
