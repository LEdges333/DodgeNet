// Calls, audio and video, one person to one person.
//
// HOW IT WORKS
//   - The sound and the picture go straight from one browser to the other (WebRTC), encrypted by the browsers.
//     They do not pass through this app's server at all, so the server's address is not part of a call.
//   - The browsers first have to agree on how to connect ("signals": an offer, an answer, network addresses to try,
//     and "hang up"). They are sent through the server (events, see services/events.js), but each signal is encrypted
//     with the keys of the two people exactly like a message. So the server cannot read a signal, and cannot make
//     one up or change one: that would be a man-in-the-middle attack on the call.
//   - The camera is part of every call from the start (an audio call is a call whose camera is off), so turning the
//     camera on or off during a call needs no new agreement.
//
// PRIVACY OF ADDRESSES
//   - The caller's network addresses are held back until the other person answers: somebody who does not answer
//     learns nothing about where the caller is. The callee's browser does not even start looking for its addresses
//     before answering.
//   - With "relay only" (a setting) the browser does not use its own addresses at all: everything goes through a TURN
//     relay, and the other person sees only the relay.
//
// THE RECORD IN THE CONVERSATION
//   When a call ends, the person who made it writes ONE message into the conversation, "missed call" / "call 2:13" (see
//   "call" in envelope.js). It is a normal encrypted message, so both people see it, also the one who was offline. A
//   call that never reached the other person (no microphone, "relay only" without a relay) leaves no record.
//
// The screen shows what getCallState() returns (a new object after every change); the streams for <video> elements
// come from getCallMedia().
import i18n from '../i18n';
import { onEvent, emitLocal } from './events';
import { getPublicKeyOf, sendCallSignal, fetchIceServers, sendCallLog, getPrivacy } from './api';
import { encryptMessage, decryptMessage, getMyPrivateKey } from './crypto';
import { getSetting } from './settings';
import { microphoneConstraints, cameraConstraints } from './devices';
import { playNotes } from './audioContext';
import { desktopNotificationsEnabled, showNotification } from './notifications';

const RING_SECONDS = 45;             // how long a call rings
const MAX_OFFER_AGE_SECONDS = 40;    // an older "calling you" (the phone was off) is not rung for
const CONNECT_TIMEOUT_MS = 30000;    // from "answered" to "connected"
const DISCONNECT_GRACE_MS = 10000;   // a short break of the connection is waited out
const NOTICE_MS = 3500;              // how long "call ended" stays on the screen
const CALL_ID = /^[0-9a-f]{24}$/;

export const callsSupported = () =>
  typeof RTCPeerConnection !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

// ---------------------------------------------------------------------------------------------- state

const IDLE = Object.freeze({
  phase: 'idle',          // idle | calling | incoming | connecting | active | ended
  callId: null,
  peer: null,             // { id, username, avatar_version }
  video: false,           // the call was started with the camera on
  incoming: false,        // true for the person who is called
  muted: false,
  cameraOn: false,
  remoteMuted: false,
  remoteCamera: false,
  startedAt: null,        // when the connection was made (ms)
  route: null,            // 'direct' | 'relay', known when connected
  note: null,             // a small notice, for example 'no_camera'
  ended: null,            // { reason, duration, incoming, video } while phase is 'ended'
  version: 0,
});

let state = IDLE;
const listeners = new Set();
const media = { local: null, remote: null };
let session = null;       // everything private about the running call
let noticeTimer = null;
let lastEnded = null;     // { peerId, at }: the record of a call arrives right after it ends and must not make a second noise

function setState(patch) {
  state = { ...state, ...patch, version: state.version + 1 };
  listeners.forEach((listener) => listener());
}

export const getCallState = () => state;
export const getCallMedia = () => media;
export function subscribeCall(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---------------------------------------------------------------------------------------------- helpers

const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
const callError = (code) => Object.assign(new Error(code), { code });
const windowInFront = () => document.visibilityState === 'visible' && document.hasFocus();

// The SDP text must not carry network addresses: they are sent separately, and later (see above).
const withoutCandidates = (sdp) =>
  `${sdp.split(/\r?\n/).filter((line) => line && !line.startsWith('a=candidate') && !line.startsWith('a=end-of-candidates')).join('\r\n')}\r\n`;

const validSdp = (sdp) => typeof sdp === 'string' && sdp.startsWith('v=0') && sdp.length < 100000;

async function signal(peer, body) {
  const key = await getPublicKeyOf(peer.id);
  const { ciphertext, nonce } = await encryptMessage(JSON.stringify(body), key, getMyPrivateKey());
  await sendCallSignal(peer.id, ciphertext, nonce, body.type === 'offer');
}

const send = (s, body) => signal(s.peer, { callId: s.callId, ...body }).catch((error) => console.warn('[calls] signal not sent:', error));

// ---------------------------------------------------------------------------------------------- tones

let toneTimer = null;
function startTone(notes, everyMs) {
  stopTones();
  const play = () => playNotes(notes, { volume: 0.18 });
  play();
  toneTimer = setInterval(play, everyMs);
}
function stopTones() {
  clearInterval(toneTimer);
  toneTimer = null;
}
const startRingtone = () => startTone([[659, 0.2], [880, 0.2], [659, 0.2], [880, 0.2]], 2500);
const startRingback = () => startTone([[440, 1.0]], 4000);

// ---------------------------------------------------------------------------------------------- media

const micProblem = (error) => callError(
  error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'mic_denied'
    : error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError' ? 'no_mic' : 'failed'
);

// The microphone, and the camera if wanted. No camera (or a busy one) does not stop the call: it goes on without video.
async function openLocalMedia(wantVideo) {
  const audio = (await microphoneConstraints()).audio;
  try {
    const video = wantVideo ? (await cameraConstraints()).video : false;
    return { stream: await navigator.mediaDevices.getUserMedia({ audio, video }), cameraFailed: false };
  } catch (error) {
    const cameraProblem = ['NotFoundError', 'OverconstrainedError', 'NotReadableError', 'AbortError'].includes(error?.name);
    if (!wantVideo || !cameraProblem) throw micProblem(error);
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio, video: false }), cameraFailed: true };
    } catch (second) {
      throw micProblem(second);
    }
  }
}

async function bindTracks(s) {
  for (const transceiver of s.pc.getTransceivers()) {
    const kind = transceiver.receiver.track.kind;
    transceiver.direction = 'sendrecv';
    if (kind === 'audio') {
      s.audioSender = transceiver.sender;
      await transceiver.sender.replaceTrack(s.audioTrack);
    } else if (kind === 'video') {
      s.videoSender = transceiver.sender;
      if (s.videoTrack) await transceiver.sender.replaceTrack(s.videoTrack);
    }
  }
}

function adoptLocalStream(s, { stream, cameraFailed }) {
  media.local = stream;
  s.audioTrack = stream.getAudioTracks()[0] ?? null;
  s.videoTrack = stream.getVideoTracks()[0] ?? null;
  setState({ cameraOn: Boolean(s.videoTrack), muted: false, note: cameraFailed ? 'no_camera' : null });
}

// ---------------------------------------------------------------------------------------------- connection

function sendMediaState(s) {
  if (s.channel?.readyState === 'open') {
    s.channel.send(JSON.stringify({ t: 'state', muted: state.muted, camera: state.cameraOn }));
  }
}

async function detectRoute(s) {
  try {
    const stats = await s.pc.getStats();
    let pair = null;
    stats.forEach((report) => { if (report.type === 'transport' && report.selectedCandidatePairId) pair = stats.get(report.selectedCandidatePairId); });
    if (!pair) stats.forEach((report) => { if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') pair = report; });
    if (!pair || session !== s) return;
    const relay = stats.get(pair.localCandidateId)?.candidateType === 'relay' || stats.get(pair.remoteCandidateId)?.candidateType === 'relay';
    setState({ route: relay ? 'relay' : 'direct' });
  } catch {
    // only for display
  }
}

// Which servers to use, and whether the person wants "relay only". This is decided first, before the microphone and
// the camera are opened: "relay only" never quietly turns into a direct call, and without a relay the call does not
// even start (so nobody is asked for the camera for a call that cannot happen).
async function prepareConnection(s) {
  const { iceServers, relayAvailable } = await fetchIceServers().catch(() => ({ iceServers: [], relayAvailable: false }));
  const relayOnly = getSetting('call-relay-only') === 'on';
  if (relayOnly && !relayAvailable) throw callError('relay_unavailable');
  s.ice = { iceServers, relayOnly };
}

async function createConnection(s) {
  const pc = new RTCPeerConnection({
    iceServers: s.ice.iceServers,
    iceTransportPolicy: s.ice.relayOnly ? 'relay' : 'all',
    bundlePolicy: 'max-bundle',
  });
  s.pc = pc;
  s.relayOnly = s.ice.relayOnly;

  // a small channel between the two browsers (not through the server) for "I muted" / "my camera is off"
  s.channel = pc.createDataChannel('control', { negotiated: true, id: 0 });
  s.channel.onopen = () => sendMediaState(s);
  s.channel.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.t === 'state' && session === s) setState({ remoteMuted: Boolean(message.muted), remoteCamera: Boolean(message.camera) });
    } catch {
      // not ours
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (!candidate) return;
    const init = candidate.toJSON();
    // the caller's addresses wait until the other person has answered
    if (s.role === 'caller' && !s.answered) s.held.push(init);
    else send(s, { type: 'candidate', candidate: init });
  };

  pc.ontrack = ({ track }) => {
    media.remote ??= new MediaStream();
    media.remote.addTrack(track);
    setState({});
  };

  pc.onconnectionstatechange = () => {
    if (session !== s) return;
    const connection = pc.connectionState;
    if (connection === 'connected') {
      clearTimeout(s.grace);
      clearTimeout(s.connectTimer);
      if (state.phase !== 'active') {
        stopTones();
        setState({ phase: 'active', startedAt: Date.now() });
        sendMediaState(s);
      }
      detectRoute(s);
    } else if (connection === 'disconnected') {
      clearTimeout(s.grace);
      s.grace = setTimeout(() => { if (session === s && pc.connectionState !== 'connected') finish(s, 'connection_failed', { tell: 'error' }); }, DISCONNECT_GRACE_MS);
    } else if (connection === 'failed') {
      finish(s, 'connection_failed', { tell: 'error' });
    }
  };
  return pc;
}

async function addRemoteCandidate(s, candidate) {
  if (!s.remoteSet) {
    s.pendingRemote.push(candidate);
    return;
  }
  await s.pc.addIceCandidate(candidate).catch((error) => console.warn('[calls] bad network address ignored:', error));
}

async function flushRemoteCandidates(s) {
  s.remoteSet = true;
  for (const candidate of s.pendingRemote.splice(0)) await addRemoteCandidate(s, candidate);
}

function waitForConnection(s) {
  clearTimeout(s.connectTimer);
  s.connectTimer = setTimeout(() => { if (session === s && state.phase !== 'active') finish(s, 'connection_failed', { tell: 'error' }); }, CONNECT_TIMEOUT_MS);
}

// ---------------------------------------------------------------------------------------------- ending

function clearTimers(s) {
  clearTimeout(s.ringTimer);
  clearTimeout(s.connectTimer);
  clearTimeout(s.grace);
}

// Ends the call on this side. `tell` is what to tell the other person ('cancel' | 'decline' | 'hangup' | 'busy' | 'error'),
// or null when they already know (they ended it) or when there is nothing to tell.
// What the caller writes into the conversation: how the call looked to the caller. null = nothing to write.
function callOutcome(reason, connected) {
  if (connected) return 'completed';                 // it was connected: however it ended, it was a call with a length
  switch (reason) {
    case 'declined': return 'declined';
    case 'busy': return 'busy';
    case 'no_answer': case 'cancelled': case 'hangup': return 'missed';
    case 'connection_failed': case 'failed': return 'failed';
    default: return null;                            // mic_denied, no_mic, relay_unavailable: the other person was never involved
  }
}

// True when a call with this person ended a moment ago: the message that arrives now is its record.
export function recentCallWith(peerId, withinMs = 15000) {
  return Boolean(lastEnded) && lastEnded.peerId === Number(peerId) && Date.now() - lastEnded.at < withinMs;
}

function finish(s, reason, { tell = null, log = true } = {}) {
  if (!s || session !== s) return;
  session = null;
  clearTimers(s);
  stopTones();
  if (tell) signal(s.peer, { type: 'bye', callId: s.callId, reason: tell }).catch(() => {});
  try { s.channel?.close(); } catch { /* already closed */ }
  try { s.pc?.close(); } catch { /* already closed */ }
  media.local?.getTracks().forEach((track) => track.stop());
  s.audioTrack?.stop();
  s.videoTrack?.stop();
  media.local = null;
  media.remote = null;
  s.notification?.close?.();

  const connected = Boolean(state.startedAt);
  const duration = connected ? Math.round((Date.now() - state.startedAt) / 1000) : 0;
  lastEnded = { peerId: s.peer.id, at: Date.now() };
  const outcome = s.role === 'caller' && s.offerSent && log ? callOutcome(reason, connected) : null;
  if (outcome) {
    sendCallLog(s.peer.id, { outcome, duration, video: state.video })
      .then(() => emitLocal('conversation-changed', { peerId: s.peer.id }))
      .catch((error) => console.warn('[calls] the record of the call was not written:', error));
  }
  setState({
    phase: 'ended', startedAt: null, route: null, note: null,
    ended: { reason, duration, incoming: s.role === 'callee', video: state.video, peer: s.peer },
  });
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if (state.phase === 'ended') { state = { ...IDLE, version: state.version + 1 }; listeners.forEach((listener) => listener()); }
  }, NOTICE_MS);
}

function newSession(role, peer, callId) {
  return { role, peer, callId, pc: null, channel: null, held: [], pendingRemote: [], remoteSet: false, answered: false,
    audioTrack: null, videoTrack: null, audioSender: null, videoSender: null, relayOnly: false, ice: null, offer: null, offerSent: false,
    ringTimer: null, connectTimer: null, grace: null, notification: null };
}

function startFresh(patch) {
  clearTimeout(noticeTimer);
  state = { ...IDLE, version: state.version };
  setState(patch);
}

const failureReason = (error) => (['mic_denied', 'no_mic', 'relay_unavailable'].includes(error?.code) ? error.code : 'failed');

// ---------------------------------------------------------------------------------------------- what a person does

// Calls `peer` ({ id, username, avatar_version }). With video: true the camera is on from the start.
export async function startCall(peer, { video = false } = {}) {
  if (!callsSupported() || (state.phase !== 'idle' && state.phase !== 'ended')) return;
  const s = newSession('caller', peer, newId());
  session = s;
  startFresh({ phase: 'calling', callId: s.callId, peer, video, incoming: false, cameraOn: video });
  try {
    await prepareConnection(s);
    if (session !== s) return;
    const local = await openLocalMedia(video);
    if (session !== s) { local.stream.getTracks().forEach((t) => t.stop()); return; }     // cancelled meanwhile
    adoptLocalStream(s, local);
    const pc = await createConnection(s);
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    await bindTracks(s);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (session !== s) return;
    await signal(peer, { type: 'offer', callId: s.callId, ts: Date.now(), video: Boolean(s.videoTrack), sdp: withoutCandidates(offer.sdp) });
    s.offerSent = true;                          // from now on the other person may have been rung: the call will be written down
    if (session !== s) return;
    startRingback();
    s.ringTimer = setTimeout(() => finish(s, 'no_answer', { tell: 'cancel' }), RING_SECONDS * 1000);
  } catch (error) {
    finish(s, failureReason(error), { tell: 'error' });
  }
}

// Answers an incoming call. With video: true the camera is turned on (if the caller has video, the person may
// also answer with sound only).
export async function acceptCall({ video = false } = {}) {
  const s = session;
  if (!s || state.phase !== 'incoming') return;
  stopTones();
  clearTimeout(s.ringTimer);
  s.notification?.close?.();
  setState({ phase: 'connecting', cameraOn: video });
  try {
    await prepareConnection(s);
    if (session !== s) return;
    const local = await openLocalMedia(video);
    if (session !== s) { local.stream.getTracks().forEach((t) => t.stop()); return; }
    adoptLocalStream(s, local);
    const pc = await createConnection(s);
    await pc.setRemoteDescription({ type: 'offer', sdp: s.offer.sdp });
    await flushRemoteCandidates(s);
    await bindTracks(s);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (session !== s) return;
    s.answered = true;
    await signal(s.peer, { type: 'answer', callId: s.callId, sdp: withoutCandidates(answer.sdp) });
    waitForConnection(s);
  } catch (error) {
    finish(s, failureReason(error), { tell: 'error' });
  }
}

export function declineCall() {
  if (state.phase === 'incoming') finish(session, 'declined', { tell: 'decline' });
}

// Cancels a call that is ringing, or ends a call that is going on.
export function hangUp() {
  const s = session;
  if (!s) return;
  if (state.phase === 'incoming') declineCall();
  else if (state.phase === 'calling') finish(s, 'cancelled', { tell: 'cancel' });
  else finish(s, 'hangup', { tell: 'hangup' });
}

export function toggleMute() {
  const s = session;
  if (!s?.audioTrack) return;
  s.audioTrack.enabled = !s.audioTrack.enabled;
  setState({ muted: !s.audioTrack.enabled });
  sendMediaState(s);
}

export async function toggleCamera() {
  const s = session;
  if (!s?.pc || !s.videoSender) return;
  if (state.cameraOn) {
    const track = s.videoTrack;
    s.videoTrack = null;
    await s.videoSender.replaceTrack(null);
    if (track) { media.local?.removeTrack(track); track.stop(); }          // the camera light goes off
    setState({ cameraOn: false });
  } else {
    try {
      const camera = await navigator.mediaDevices.getUserMedia(await cameraConstraints());
      if (session !== s) { camera.getTracks().forEach((t) => t.stop()); return; }
      const track = camera.getVideoTracks()[0];
      s.videoTrack = track;
      media.local?.addTrack(track);
      await s.videoSender.replaceTrack(track);
      setState({ cameraOn: true, note: null });
    } catch {
      setState({ note: 'no_camera' });
    }
  }
  sendMediaState(s);
}

// ---------------------------------------------------------------------------------------------- what arrives

// The ids of the calls seen lately. A genuine offer that is sent a second time (a server that replays what it
// has stored) has an id that was already seen, and is ignored.
const seenCalls = new Set();
function remember(callId) {
  seenCalls.add(callId);
  if (seenCalls.size > 200) seenCalls.delete(seenCalls.values().next().value);
}
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;     // the sender's clock may differ, but not by hours

async function onOffer(from, body, meta) {
  if (!validSdp(body.sdp)) return;
  if (meta.age > MAX_OFFER_AGE_SECONDS) return;                       // an old call that nobody can answer any more
  if (seenCalls.has(body.callId)) return;                              // the same call again: a replay
  if (!Number.isFinite(body.ts) || Math.abs(Date.now() - body.ts) > CLOCK_TOLERANCE_MS) return;   // too old, or from the future
  remember(body.callId);
  if (!callsSupported()) { signal(from, { type: 'bye', callId: body.callId, reason: 'busy' }).catch(() => {}); return; }

  // The person may not take calls, or may have blocked the caller (the server already refuses most of that, but a
  // browser that is not ours could still send it): it does not ring and answers as if busy.
  try {
    const privacy = await getPrivacy();
    if (privacy.call === 'nobody' || privacy.blocked.some((blocked) => blocked.id === from.id)) {
      signal(from, { type: 'bye', callId: body.callId, reason: 'busy' }).catch(() => {});
      return;
    }
  } catch {
    // the settings cannot be read right now: the call rings (better than a lost call)
  }

  if (state.phase === 'ended') startFresh({});
  if (state.phase !== 'idle') {
    // Both called each other at the same moment: the person with the smaller id keeps their call, the other one
    // gives up theirs and rings. Otherwise we are busy.
    const same = session && session.peer.id === from.id && state.phase === 'calling';
    if (same && Number(localStorage.getItem('userId')) > from.id) {
      finish(session, 'cancelled', { tell: 'cancel', log: false });
      startFresh({});
    } else {
      signal(from, { type: 'bye', callId: body.callId, reason: 'busy' }).catch(() => {});
      return;
    }
  }

  const s = newSession('callee', from, body.callId);
  s.offer = { sdp: body.sdp, video: Boolean(body.video) };
  session = s;
  startFresh({ phase: 'incoming', callId: s.callId, peer: from, video: s.offer.video, incoming: true, remoteCamera: s.offer.video });
  startRingtone();
  s.ringTimer = setTimeout(() => finish(s, 'missed', { tell: null }), Math.max(1, RING_SECONDS - meta.age) * 1000);
  if (!windowInFront() && desktopNotificationsEnabled()) {
    s.notification = showNotification(from.username || 'DodgeNet', {
      body: i18n.t('calls.incomingNotification'), tag: 'call', requireInteraction: true,
    });
  }
}

async function onAnswer(from, body) {
  const s = session;
  if (!s || s.role !== 'caller' || s.callId !== body.callId || s.peer.id !== from.id || s.answered || !validSdp(body.sdp)) return;
  clearTimeout(s.ringTimer);
  stopTones();
  try {
    await s.pc.setRemoteDescription({ type: 'answer', sdp: body.sdp });
    s.answered = true;
    setState({ phase: 'connecting' });
    waitForConnection(s);
    await flushRemoteCandidates(s);
    // only now, that the other person has answered, our own network addresses are sent
    for (const candidate of s.held.splice(0)) send(s, { type: 'candidate', candidate });
  } catch {
    finish(s, 'failed', { tell: 'error' });
  }
}

async function onCandidate(from, body) {
  const s = session;
  const c = body.candidate;
  if (!s || s.callId !== body.callId || s.peer.id !== from.id) return;
  if (!c || typeof c.candidate !== 'string' || c.candidate.length > 2000) return;
  await addRemoteCandidate(s, { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null });
}

function onBye(from, body) {
  const s = session;
  if (!s || s.callId !== body.callId || s.peer.id !== from.id) return;
  const reasons = { cancel: s.role === 'callee' ? 'missed' : 'cancelled', decline: 'declined', busy: 'busy', hangup: 'hangup', error: 'failed' };
  finish(s, reasons[body.reason] ?? 'hangup', { tell: null });
}

async function handleEvent(data) {
  let body;
  try {
    const key = await getPublicKeyOf(data.from);
    const text = await decryptMessage(data.payload, data.nonce, key, getMyPrivateKey());
    if (text === null) {                         // not from this person, or changed on the way: the signal is thrown away
      console.warn('[calls] a signal that could not be verified was ignored');
      return null;
    }
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || !CALL_ID.test(String(body.callId))) return null;
  return {
    from: { id: Number(data.from), username: String(data.from_username ?? ''), avatar_version: data.avatar_version ?? null },
    body,
  };
}

// Starts listening to the signals. Called once by the screen that shows calls (components/CallOverlay.jsx).
export function initCalls() {
  let queue = Promise.resolve();      // one signal after another: a network address must not overtake its offer
  return onEvent('call', (data, meta) => {
    queue = queue.then(async () => {
      const signalData = await handleEvent(data);
      if (!signalData) return;
      const { from, body } = signalData;
      switch (body.type) {
        case 'offer': return onOffer(from, body, meta);
        case 'answer': return onAnswer(from, body);
        case 'candidate': return onCandidate(from, body);
        case 'bye': return onBye(from, body);
        default: return undefined;
      }
    }).catch((error) => console.warn('[calls] a signal failed:', error));
  });
}
