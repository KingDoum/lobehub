import type { LocalHeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import {
  createPiRpcAgentHandle,
  type PiRpcStartupControl,
  preparePiRpcInput,
} from '@lobechat/heterogeneous-agents/rpc';
import { createCodexAgentHandle, spawnAgent } from '@lobechat/heterogeneous-agents/spawn';

import { cliVersion } from '../../pkg';

/**
 * Runtime factories for `lh hetero exec`. Pi uses RPC; other agents fall
 * through to the generic one-shot `spawnAgent`.
 */
const spawnRuntimeRegistry: Partial<
  Record<
    LocalHeterogeneousAgentType,
    (
      spawnOpts: Parameters<typeof spawnAgent>[0],
      lifecycle?: {
        onRawStdout?: (chunk: Buffer) => void;
        onStartupControl?: (control: PiRpcStartupControl) => void;
      },
    ) => Promise<Awaited<ReturnType<typeof spawnAgent>>>
  >
> = {
  pi: async (spawnOpts, lifecycle) =>
    createPiRpcAgentHandle({
      ...(await preparePiRpcInput(spawnOpts.prompt, {
        args: spawnOpts.extraArgs ?? [],
        lobeHubContext: !!spawnOpts.env?.LOBEHUB_TOPIC_ID && spawnOpts.lobeHubCli !== false,
      })),
      commandPath: spawnOpts.command!,
      cwd: spawnOpts.cwd ?? process.cwd(),
      detached: spawnOpts.detached,
      env: { ...process.env, ...spawnOpts.env },
      operationId: spawnOpts.operationId,
      onRawStdout: lifecycle?.onRawStdout,
      onStartupControl: lifecycle?.onStartupControl,
      resumeSessionId: spawnOpts.resumeSessionId,
      uploadImage: spawnOpts.uploadImage,
    }),
};

/**
 * Spawn native Codex, a registered runtime factory, or the generic one-shot spawn.
 * `onRawStdout` (raw-dump tee) reaches all; RPC runtimes install it pre-handshake.
 */
export const spawnAgentOrRuntime = (
  spawnOpts: Parameters<typeof spawnAgent>[0],
  onRawStdout?: (chunk: Buffer) => void,
  onStartupControl?: (control: PiRpcStartupControl) => void,
  nativeCodex?: false | { onProcessGroupChange: (pgid: number, running: boolean) => void },
): Promise<Awaited<ReturnType<typeof spawnAgent>>> => {
  if (nativeCodex)
    return createCodexAgentHandle({
      askUserBridge: spawnOpts.askUserBridge,
      clientVersion: cliVersion,
      args: spawnOpts.extraArgs ?? [],
      collaborationMode: spawnOpts.collaborationMode,
      commandPath: spawnOpts.command!,
      cwd: spawnOpts.cwd ?? process.cwd(),
      env: { ...process.env, ...spawnOpts.env },
      onProcessGroupChange: nativeCodex.onProcessGroupChange,
      onRawStdout,
      onStartupControl,
      operationId: spawnOpts.operationId,
      prompt: spawnOpts.prompt,
      resumeSessionId: spawnOpts.resumeSessionId,
      uploadImage: spawnOpts.uploadImage,
    });
  const runtimeFactory = spawnRuntimeRegistry[spawnOpts.agentType as LocalHeterogeneousAgentType];
  if (runtimeFactory) return runtimeFactory(spawnOpts, { onRawStdout, onStartupControl });
  return spawnAgent({ ...spawnOpts, onRawStdout });
};
