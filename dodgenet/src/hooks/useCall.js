import { useSyncExternalStore } from 'react';
import { getCallState, subscribeCall } from '../services/calls';

// The state of the call (see services/calls.js): the component is drawn again whenever it changes.
export function useCall() {
  return useSyncExternalStore(subscribeCall, getCallState);
}
