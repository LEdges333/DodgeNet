import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting } from '../../services/settings';
import { listAudioDevices, outputSelectionSupported, microphoneConstraints, applyOutputDevice, askForMicrophoneAccess, chooseDevice } from '../../services/devices';
import { acquireAudio, releaseAudio } from '../../services/audioContext';
import { makeToneWav } from '../../utils/tone';
import '../../App.css';

const problemCode = (error) => {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'denied';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'no_device';
  return 'failed';
};

// A short test of the chosen microphone: the bar moves when there is sound. The microphone is open only while the
// test runs, and is closed when it is stopped, when another microphone is chosen (the parent gives this component a new
// `key` then) and when the page is left.
function MicTest() {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState(null);
  const stopper = useRef(null);
  const alive = useRef(true);                    // false once the section is left: a start that finishes later must not keep the microphone open

  const stop = () => {
    stopper.current?.();
    stopper.current = null;
    setRunning(false);
    setLevel(0);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopper.current?.();
      stopper.current = null;
    };
  }, []);

  const start = async () => {
    setError(null);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(await microphoneConstraints());
    } catch (failure) {
      setError(problemCode(failure));
      return;
    }
    if (!alive.current) {                        // the person left while the browser was opening the microphone
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const audio = acquireAudio();
    let frame = null;
    let source = null;
    let analyser = null;
    if (audio) {
      analyser = audio.createAnalyser();
      analyser.fftSize = 256;
      source = audio.createMediaStreamSource(stream);
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      let last = 0;
      const tick = (now) => {
        frame = requestAnimationFrame(tick);
        if (now - last < 60) return;
        last = now;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) sum += ((value - 128) / 128) ** 2;
        setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 3));
      };
      frame = requestAnimationFrame(tick);
    }
    stopper.current = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      source?.disconnect();
      analyser?.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      if (audio) releaseAudio();
    };
    setRunning(true);
  };

  return (
    <div className="settings-test">
      <button type="button" className="settings-button" onClick={running ? stop : start}>
        {running ? t('settings.audio.stopTest') : t('settings.audio.testMic')}
      </button>
      {running && <p className="settings-hint">{t('settings.audio.testHint')}</p>}
      <span className="voice-level settings-level" role="meter" aria-label={t('settings.audio.input')} aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(level.toFixed(2))}>
        <i style={{ transform: `scaleX(${level})` }} />
      </span>
      {error && <p className="error-text">{t(`chat.voice.errors.${error}`)}</p>}
    </div>
  );
}

// Which microphone and which speakers the app uses (voice messages, the player, later calls).
function AudioSettings() {
  const { t } = useTranslation();
  const input = useSetting('audio-input');
  const inputLabel = useSetting('audio-input-label');
  const output = useSetting('audio-output');
  const outputLabel = useSetting('audio-output-label');
  const [devices, setDevices] = useState({ inputs: [], outputs: [], named: true });
  const [error, setError] = useState(null);
  const canChooseOutput = outputSelectionSupported();

  // the list is read again when a device is plugged in or removed
  useEffect(() => {
    let alive = true;
    const read = () => listAudioDevices().then((list) => { if (alive) setDevices(list); }).catch(() => {});
    read();
    navigator.mediaDevices?.addEventListener?.('devicechange', read);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', read);
    };
  }, []);

  const allowAccess = async () => {
    setError(null);
    try {
      await askForMicrophoneAccess();
      setDevices(await listAudioDevices());
    } catch (failure) {
      setError(problemCode(failure));
    }
  };

  const playTestSound = async () => {
    const url = URL.createObjectURL(makeToneWav());
    const player = new Audio(url);
    player.onended = () => URL.revokeObjectURL(url);
    await applyOutputDevice(player);
    player.play().catch(() => URL.revokeObjectURL(url));
  };

  const name = (device, index, key) => device.label || t(key, { n: index + 1 });
  // a device that is not connected today is shown as the default (the choice itself is kept for the day it is back)
  // (by name too: the id may be new, see resolveDevice in services/devices.js)
  const shown = (chosen, chosenLabel, list) => {
    if (list.some((d) => d.deviceId === chosen)) return chosen;
    return list.find((d) => chosenLabel && d.label === chosenLabel)?.deviceId ?? '';
  };
  const choose = (kind, list, id) => chooseDevice(kind, list.find((d) => d.deviceId === id) ?? null);

  return (
    <div>
      <div className="settings-field">
        <label htmlFor="audio-input-select">{t('settings.audio.input')}</label>
        <select id="audio-input-select" className="settings-select" value={shown(input, inputLabel, devices.inputs)} onChange={(e) => choose('input', devices.inputs, e.target.value)}>
          <option value="">{t('settings.audio.systemDefault')}</option>
          {devices.inputs.filter((d) => d.deviceId !== 'default').map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>{name(d, i, 'settings.audio.inputNumber')}</option>
          ))}
        </select>
      </div>

      {!devices.named && devices.inputs.length > 0 && (
        <div className="settings-note">
          <p className="settings-hint">{t('settings.audio.needAccessHint')}</p>
          <button type="button" className="settings-button secondary" onClick={allowAccess}>{t('settings.audio.allowAccess')}</button>
        </div>
      )}

      {/* keyed by the microphone that is really chosen, not by the stored id (which is renewed when a test starts) */}
      <MicTest key={shown(input, inputLabel, devices.inputs)} />

      <div className="settings-field">
        <label htmlFor="audio-output-select">{t('settings.audio.output')}</label>
        {canChooseOutput ? (
          <select id="audio-output-select" className="settings-select" value={shown(output, outputLabel, devices.outputs)} onChange={(e) => choose('output', devices.outputs, e.target.value)}>
            <option value="">{t('settings.audio.systemDefault')}</option>
            {devices.outputs.filter((d) => d.deviceId !== 'default').map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>{name(d, i, 'settings.audio.outputNumber')}</option>
            ))}
          </select>
        ) : (
          <p className="settings-hint">{t('settings.audio.outputUnsupported')}</p>
        )}
      </div>
      <div className="settings-test">
        <button type="button" className="settings-button secondary" onClick={playTestSound}>{t('settings.audio.testSpeaker')}</button>
      </div>

      {error && <p className="error-text">{t(`chat.voice.errors.${error}`)}</p>}
    </div>
  );
}

export default AudioSettings;
