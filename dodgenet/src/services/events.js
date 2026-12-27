// Live events from the server: "you have a new message", later "someone is calling you".
//
// One request is kept open at a time ("long polling", see GET /api/events in the backend): the server answers as soon
// as there is an event, or after about 25 seconds with nothing, and the next request goes out at once. It is an
// ordinary HTTP request, so it passes through a CDN or a proxy where WebSocket often does not.
//
//   startEvents() / stopEvents()      called when a person logs in / out (see components/RealtimeBridge.jsx)
//   onEvent('message', fn)            fn(data, { id, age }) is called for each event of this type; returns a function that unsubscribes
//   onEvent('resync', fn)             the connection was lost for a while and is back (or the server was reset): events
//                                     may have been missed, so reload what you show
import axios from 'axios';
import { fetchEvents } from './api';

const listeners = new Map();   // event type -> set of functions

export function onEvent(type, listener) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(listener);
  return () => listeners.get(type)?.delete(listener);
}

function emit(type, data, meta = {}) {
  for (const listener of [...(listeners.get(type) ?? [])]) {
    try {
      listener(data, meta);
    } catch (error) {
      console.error(`[events] a handler of "${type}" failed:`, error);   // one broken handler must not stop the others
    }
  }
}

// Tells the screens of THIS device about something that happened here (a record of a call was written into a
// conversation): they read the conversation again. The server is not involved.
export function emitLocal(type, data) {
  emit(type, data, { local: true });
}

// A pause before the next try after a failure. It ends at once when the browser says that the network is back, or when
// the person comes back to the tab: waiting out a long pause then would only delay a message or a call.
const sleep = (ms) => new Promise((resolve) => {
  const done = () => {
    clearTimeout(timer);
    window.removeEventListener('online', done);
    document.removeEventListener('visibilitychange', onVisible);
    resolve();
  };
  const onVisible = () => { if (document.visibilityState === 'visible') done(); };
  const timer = setTimeout(done, ms);
  window.addEventListener('online', done);
  document.addEventListener('visibilitychange', onVisible);
});
const MAX_RETRY_DELAY_MS = 15000;
// The server keeps at most two waiting requests of a person and ends the oldest when a third arrives (another tab, or a
// reload). The tab whose request was ended waits a little before it asks again, so that three tabs do not end each
// other's requests all the time; coming back to that tab (or the network coming back) ends the pause at once.
const SUPERSEDED_PAUSE_MS = 5000;

let running = false;
let generation = 0;            // changes at every start/stop, so a loop that was replaced knows that it must end
let controller = null;

export const eventsRunning = () => running;

export function startEvents() {
  if (running) return;
  running = true;
  loop(++generation);
}

export function stopEvents() {
  running = false;
  generation += 1;
  controller?.abort();
  controller = null;
}

async function loop(mine) {
  let cursor = null;           // the id of the last event seen; null until the first answer
  let failures = 0;

  while (running && mine === generation) {
    controller = new AbortController();
    try {
      // The first call only learns the current cursor (older events are not news); the rest wait for events.
      // After a failure the first call does not wait either: it answers at once, so the connection status of the
      // page turns back to "connected" right away instead of after up to 25 seconds.
      const wait = cursor === null || failures > 0 ? 0 : 25;
      const data = await fetchEvents(cursor ?? -1, { wait, signal: controller.signal });
      if (mine !== generation) return;

      const recovered = failures > 0;
      failures = 0;

      if (cursor === null || data.reset) {
        cursor = data.cursor;
        if (recovered || data.reset) emit('resync', {});
        continue;
      }
      cursor = data.cursor;
      if (recovered) emit('resync', {});
      for (const event of data.events) emit(event.type, event.data, { id: event.id, age: event.age ?? 0 });
      if (data.superseded) await sleep(SUPERSEDED_PAUSE_MS + Math.random() * 2000);
    } catch (error) {
      if (mine !== generation || axios.isCancel(error)) return;
      if (error.response?.status === 401) {     // not logged in any more (the token expired)
        running = false;
        return;
      }
      failures += 1;
      await sleep(Math.min(1000 * 2 ** (failures - 1), MAX_RETRY_DELAY_MS));
    }
  }
}
