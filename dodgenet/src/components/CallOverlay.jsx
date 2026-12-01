import React, { useEffect, useRef, useState } from 'react';
import { Phone, PhoneOff, Video, VideoOff, Mic, MicOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCall } from '../hooks/useCall';
import { initCalls, acceptCall, declineCall, hangUp, toggleMute, toggleCamera, getCallMedia } from '../services/calls';
import { applyOutputDevice } from '../services/devices';
import { formatDuration } from '../utils/format';
import Avatar from './Avatar';
import '../App.css';

// A <video> that shows one of the streams of the call. The sound of the other person comes out of the "remote" one,
// so it exists even when the call has no picture (it is then just hidden).
function CallVideo({ which, version, className, muted = false }) {
  const element = useRef(null);
  useEffect(() => {
    const stream = getCallMedia()[which];
    if (element.current && element.current.srcObject !== stream) {
      element.current.srcObject = stream;
      if (which === 'remote' && stream) applyOutputDevice(element.current);   // the speakers chosen in the settings
    }
  }, [which, version]);
  return <video ref={element} className={className} autoPlay playsInline muted={muted} />;
}

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="call-timer" data-testid="call-timer">{formatDuration((now - since) / 1000)}</span>;
}

function IncomingCall({ call }) {
  const { t } = useTranslation();
  const answer = useRef(null);
  useEffect(() => { answer.current?.focus(); }, []);

  const onKeyDown = (event) => { if (event.key === 'Escape') declineCall(); };

  return (
    <div className="call-incoming" role="alertdialog" aria-labelledby="call-title" aria-describedby="call-kind" onKeyDown={onKeyDown}>
      <Avatar userId={call.peer.id} version={call.peer.avatar_version} name={call.peer.username} size={72} />
      <h3 id="call-title">{call.peer.username}</h3>
      <p id="call-kind">{call.video ? t('calls.incomingVideo') : t('calls.incomingVoice')}</p>
      <div className="call-buttons">
        <button type="button" className="call-button decline" onClick={declineCall} aria-label={t('calls.decline')} title={t('calls.decline')}>
          <PhoneOff size={22} aria-hidden="true" />
        </button>
        <button type="button" ref={answer} className="call-button answer" onClick={() => acceptCall({ video: false })}
          aria-label={call.video ? t('calls.answerVoiceOnly') : t('calls.answer')} title={call.video ? t('calls.answerVoiceOnly') : t('calls.answer')}>
          <Phone size={22} aria-hidden="true" />
        </button>
        {call.video && (
          <button type="button" className="call-button answer" onClick={() => acceptCall({ video: true })}
            aria-label={t('calls.answerVideo')} title={t('calls.answerVideo')}>
            <Video size={22} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function CallWindow({ call }) {
  const { t } = useTranslation();
  const ringing = call.phase === 'calling';
  const connecting = call.phase === 'connecting';
  const active = call.phase === 'active';
  const showRemoteVideo = active && call.remoteCamera;
  const status = ringing ? t('calls.calling') : connecting ? t('calls.connecting') : null;

  return (
    <div className="call-window" role="dialog" aria-label={t('calls.callWith', { name: call.peer.username })} data-call-phase={call.phase}>
      <div className="call-stage">
        <CallVideo which="remote" version={call.version} className={`call-remote${showRemoteVideo ? '' : ' hidden'}`} />
        {!showRemoteVideo && (
          <div className="call-who">
            <Avatar userId={call.peer.id} version={call.peer.avatar_version} name={call.peer.username} size={96} />
            <h3>{call.peer.username}</h3>
            {status && <p>{status}</p>}
            {active && <Elapsed since={call.startedAt} />}
          </div>
        )}
        {call.cameraOn && <CallVideo which="local" version={call.version} className="call-self" muted />}
        <div className="call-info">
          {showRemoteVideo && <span className="call-name">{call.peer.username}</span>}
          {showRemoteVideo && <Elapsed since={call.startedAt} />}
          {call.remoteMuted && active && <MicOff size={14} aria-label={t('calls.peerMuted', { name: call.peer.username })} />}
          {call.route && <span className="call-route" data-route={call.route}>{call.route === 'relay' ? t('calls.routeRelay') : t('calls.routeDirect')}</span>}
        </div>
      </div>

      <div className="call-controls">
        {!ringing && (
          <>
            <button type="button" className={`call-button${call.muted ? ' off' : ''}`} onClick={toggleMute}
              aria-pressed={call.muted} aria-label={call.muted ? t('calls.unmute') : t('calls.mute')} title={call.muted ? t('calls.unmute') : t('calls.mute')}>
              {call.muted ? <MicOff size={22} aria-hidden="true" /> : <Mic size={22} aria-hidden="true" />}
            </button>
            <button type="button" className={`call-button${call.cameraOn ? '' : ' off'}`} onClick={toggleCamera}
              aria-pressed={call.cameraOn} aria-label={call.cameraOn ? t('calls.cameraOff') : t('calls.cameraOn')} title={call.cameraOn ? t('calls.cameraOff') : t('calls.cameraOn')}>
              {call.cameraOn ? <Video size={22} aria-hidden="true" /> : <VideoOff size={22} aria-hidden="true" />}
            </button>
          </>
        )}
        <button type="button" className="call-button decline" onClick={hangUp}
          aria-label={ringing ? t('calls.cancel') : t('calls.hangUp')} title={ringing ? t('calls.cancel') : t('calls.hangUp')}>
          <PhoneOff size={22} aria-hidden="true" />
        </button>
      </div>
      {call.note === 'no_camera' && <p className="call-note">{t('calls.noCamera')}</p>}
    </div>
  );
}

function EndedNotice({ call }) {
  const { t } = useTranslation();
  const { reason, duration } = call.ended;
  return (
    <div className="call-ended" role="status">
      <span>{t(`calls.ended.${reason}`)}</span>
      {reason === 'hangup' && duration > 0 && <span className="call-timer">{formatDuration(duration)}</span>}
    </div>
  );
}

// Everything about a call that is on the screen: the incoming call, the call itself, and "call ended".
// Mounted once in App, so a call is visible on every page.
function CallOverlay() {
  const call = useCall();
  useEffect(() => initCalls(), []);

  if (call.phase === 'idle') return null;
  return (
    <div className="call-overlay">
      {call.phase === 'incoming' && <IncomingCall call={call} />}
      {['calling', 'connecting', 'active'].includes(call.phase) && <CallWindow call={call} />}
      {call.phase === 'ended' && <EndedNotice call={call} />}
    </div>
  );
}

export default CallOverlay;
