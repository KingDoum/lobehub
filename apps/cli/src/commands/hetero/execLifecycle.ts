import { AskUserMcpLifecycle } from './builtinMcp';

/** Own the MCP lifecycle above every startup path, including throws before the first spawn. */
export const withHeteroMcpLifecycle = async <T>(
  run: (lifecycle: AskUserMcpLifecycle) => Promise<T>,
): Promise<T> => {
  const lifecycle = new AskUserMcpLifecycle();
  try {
    return await run(lifecycle);
  } finally {
    await lifecycle.dispose();
  }
};

const exitForStartupCancellation = async (
  lifecycle: AskUserMcpLifecycle,
  signal: NodeJS.Signals,
): Promise<never> => {
  await lifecycle.dispose();
  process.exit(signal === 'SIGINT' ? 130 : 143);
};

export const exitIfStartupCancelled = async (
  lifecycle: AskUserMcpLifecycle,
  signal?: NodeJS.Signals,
) => {
  if (signal) await exitForStartupCancellation(lifecycle, signal);
};
