/** Clear ordinary and legacy private bindings without retaining a memory-bearing session. */
export const memorySessionUpdate = () => ({
  heteroMemorySession: undefined,
  heteroSessionId: undefined,
});
