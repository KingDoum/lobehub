/** A private binding can only replace the ordinary one after a successful finish. */
export const memorySessionUpdate = (fingerprint?: string, sessionId?: string) => {
  const binding = fingerprint && sessionId ? { fingerprint, sessionId } : undefined;
  return {
    heteroMemorySession: binding,
    ...(binding && { heteroSessionCarryover: undefined }),
    heteroSessionId: undefined,
  };
};
