/** Selected Agents that cannot be offered by the Channel picker in the current scope. */
export const unavailableChannelAgentIds = (
  selected: Array<{ agentId: string }>,
  options: Array<{ id: string }> | undefined,
) => {
  if (!options) return [];
  const available = new Set(options.map(({ id }) => id));
  return selected.map(({ agentId }) => agentId).filter((agentId) => !available.has(agentId));
};
