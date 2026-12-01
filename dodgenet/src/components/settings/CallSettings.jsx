import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting, setSetting } from '../../services/settings';
import { listAudioDevices, cameraConstraints, chooseDevice } from '../../services/devices';
import { fetchIceServers } from '../../services/api';
import SettingSwitch from './SettingSwitch';
import '../../App.css';

// A look at the chosen camera. The camera is open only while this runs, and is closed when it is stopped, when another
// camera is chosen (the parent gives this component a new `key`) and when the page is left.
function CameraTest() {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState(null);
  const video = useRef(null);
  const stream = useRef(null);
  const alive = useRef(true);                    // false once the section is left: a start that finishes later must not keep the camera open

  const stop = () => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setRunning(false);
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const start = async () => {
    setProblem(null);
    try {
      const opened = await navigator.mediaDevices.getUserMedia(await cameraConstraints());
      if (!alive.current) {                      // the person left meanwhile: do not leave the camera on
        opened.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = opened;
      setRunning(true);
      video.current.srcObject = stream.current;
    } catch (error) {
      setProblem(error?.name === 'NotAllowedError' ? 'denied' : error?.name === 'NotFoundError' ? 'no_device' : 'failed');
    }
  };

  return (
    <div className="settings-test">
      <button type="button" className="settings-button" onClick={running ? stop : start}>
        {running ? t('settings.calls.stopCamera') : t('settings.calls.testCamera')}
      </button>
      <video ref={video} className={`camera-preview${running ? '' : ' hidden'}`} autoPlay playsInline muted aria-label={t('settings.calls.camera')} />
      {problem && <p className="error-text">{t(`chat.voice.errors.${problem}`)}</p>}
    </div>
  );
}

const urlsOf = (server) => (Array.isArray(server.urls) ? server.urls : [server.urls]);

function CallSettings() {
  const { t } = useTranslation();
  const camera = useSetting('video-input');
  const cameraLabel = useSetting('video-input-label');
  const relayOnly = useSetting('call-relay-only') === 'on';
  const [cameras, setCameras] = useState([]);
  const [servers, setServers] = useState(null);       // { iceServers, relayAvailable }, or false when it could not be read

  useEffect(() => {
    let alive = true;
    const read = () => listAudioDevices().then((list) => { if (alive) setCameras(list.cameras); }).catch(() => {});
    read();
    navigator.mediaDevices?.addEventListener?.('devicechange', read);
    fetchIceServers().then((data) => { if (alive) setServers(data); }).catch(() => { if (alive) setServers(false); });
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', read);
    };
  }, []);

  const shown = cameras.some((d) => d.deviceId === camera) ? camera : (cameras.find((d) => cameraLabel && d.label === cameraLabel)?.deviceId ?? '');

  let serversText = null;
  if (servers) {
    const urls = servers.iceServers.flatMap(urlsOf);
    serversText = servers.relayAvailable ? 'serversTurn' : urls.some((u) => String(u).startsWith('stun:')) ? 'serversStun' : 'serversNone';
  }
  const relayBlocked = servers && !servers.relayAvailable;

  return (
    <div>
      <div className="settings-field">
        <label htmlFor="camera-select">{t('settings.calls.camera')}</label>
        <select id="camera-select" className="settings-select" value={shown}
          onChange={(e) => chooseDevice('camera', cameras.find((d) => d.deviceId === e.target.value) ?? null)}>
          <option value="">{t('settings.audio.systemDefault')}</option>
          {cameras.filter((d) => d.deviceId !== 'default').map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>{d.label || t('settings.calls.cameraNumber', { n: i + 1 })}</option>
          ))}
        </select>
      </div>
      {/* keyed by the camera that is really chosen (found by name when the id is new), not by the stored id: the stored id is renewed while a test starts, and that must not restart the test */}
      <CameraTest key={shown} />

      <SettingSwitch
        label={t('settings.calls.relayOnly')}
        help={relayBlocked && !relayOnly ? t('settings.calls.relayUnavailable') : t('settings.calls.relayOnlyHelp')}
        checked={relayOnly}
        disabled={Boolean(relayBlocked) && !relayOnly}
        onChange={(on) => setSetting('call-relay-only', on ? 'on' : 'off')}
      />

      <div className="settings-field">
        <span className="settings-subtitle">{t('settings.calls.serversTitle')}</span>
        <p className="settings-hint" data-testid="ice-status">{serversText ? t(`settings.calls.${serversText}`) : '…'}</p>
      </div>
    </div>
  );
}

export default CallSettings;
