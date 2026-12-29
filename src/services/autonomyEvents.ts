const eventName = 'lobehub:autonomy-changed';
let channel: BroadcastChannel | undefined;

// Use one sender/receiver per window so its own broadcast won't duplicate the local event.
const getChannel = () => {
  try {
    if (typeof window.BroadcastChannel === 'function')
      return (channel ??= new window.BroadcastChannel(eventName));
  } catch {
    // Storage-restricted windows still have local events and polling.
  }
};

export const notifyAutonomyChange = () => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(eventName));
  getChannel()?.postMessage(null);
};

export const subscribeAutonomyChange = (refresh: () => void) => {
  const receiver = getChannel();
  receiver?.addEventListener('message', refresh);
  window.addEventListener(eventName, refresh);
  return () => {
    receiver?.removeEventListener('message', refresh);
    window.removeEventListener(eventName, refresh);
  };
};
