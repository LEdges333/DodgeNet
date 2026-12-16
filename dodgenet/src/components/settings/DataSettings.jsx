import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting, setSetting } from '../../services/settings';
import { AUTOLOAD_LIMITS, dataSaverOn } from '../../services/autoload';
import { usePowerSaving } from '../../services/power';
import { canChooseLocation, clearFinished, useDownloads } from '../../services/downloads';
import DownloadRow from '../DownloadRow';
import '../../App.css';

function LimitSelect({ id, label, settingKey }) {
  const { t } = useTranslation();
  const value = useSetting(settingKey);

  const optionLabel = (limit) => {
    if (limit === 'never' || limit === 'always') return t(`settings.data.${limit}`);
    return t('settings.data.upTo', { size: limit });
  };

  return (
    <div className="settings-row">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="settings-select" value={value} onChange={(event) => setSetting(settingKey, event.target.value)}>
        {AUTOLOAD_LIMITS.map((limit) => (
          <option key={limit} value={limit}>{optionLabel(limit)}</option>
        ))}
      </select>
    </div>
  );
}

// What is downloaded without a tap. The decision itself is in services/autoload.js.
function DataSettings() {
  const { t } = useTranslation();
  const powerSaving = usePowerSaving();   // also redraws the page when the battery or the power settings change
  const paused = powerSaving ? 'power' : (dataSaverOn() ? 'saver' : null);
  const saveMode = useSetting('save-mode');
  const canAsk = canChooseLocation();
  const downloads = useDownloads();

  return (
    <div>
      <LimitSelect id="autoload-images" label={t('settings.data.images')} settingKey="autoload-images" />
      <LimitSelect id="autoload-audio" label={t('settings.data.audio')} settingKey="autoload-audio" />
      <p className="settings-hint">{t('settings.data.help')}</p>
      {paused && (
        <p className="settings-status" role="status">
          {t(paused === 'power' ? 'settings.data.pausedPower' : 'settings.data.pausedSaver')}
        </p>
      )}

      <div className="settings-row">
        <label htmlFor="save-mode">{t('settings.data.saveMode')}</label>
        <select
          id="save-mode"
          className="settings-select"
          value={canAsk ? saveMode : 'browser'}
          disabled={!canAsk}
          onChange={(event) => setSetting('save-mode', event.target.value)}
        >
          <option value="browser">{t('settings.data.saveBrowser')}</option>
          <option value="ask">{t('settings.data.saveAsk')}</option>
        </select>
      </div>
      {!canAsk && <p className="settings-hint">{t('settings.data.saveUnsupported')}</p>}

      <h3 className="settings-subtitle">{t('downloads.title')}</h3>
      {downloads.length === 0 ? (
        <p className="settings-hint">{t('downloads.empty')}</p>
      ) : (
        <>
          <div className="download-list">
            {downloads.map((download) => (
              <DownloadRow key={download.id} item={download} />
            ))}
          </div>
          <button
            type="button"
            className="settings-button secondary"
            onClick={clearFinished}
            disabled={downloads.every((download) => download.status === 'downloading')}
          >
            {t('downloads.clear')}
          </button>
        </>
      )}
      <p className="settings-hint">{t('downloads.note')}</p>
    </div>
  );
}

export default DataSettings;
