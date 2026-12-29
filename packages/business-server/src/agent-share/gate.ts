// The fork runs shared agents in Channels. Use the same grants during discovery and dispatch.
export { isShareBlockedBuiltinDispatch } from '@/server/services/aiAgent/shareGate/dispatch';
export {
  filterPluginsByShareGate,
  filterSkillsByShareGate,
  getShareGrantActivatedPluginIds,
  getShareGrantedExtensionIds,
  shareGateGrantsCloudSandbox,
} from '@/server/services/aiAgent/shareGate/grants';
export {
  applyShareGateToActivator,
  applyShareGateToToolSet,
} from '@/server/services/aiAgent/shareGate/toolSet';
