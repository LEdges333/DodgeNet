import React from 'react';
import { File as FileIcon, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cancelDownload, retryDownload } from '../services/downloads';
import { formatSize } from '../utils/format';

// One line of the downloads list: the name, the size and the progress (or the result), and a button:
// cancel while it is downloading, try again when it was cancelled or failed.
function DownloadRow({ item }) {
  const { t } = useTranslation();
  const downloading = item.status === 'downloading';
  const percent = Math.round(item.progress * 100);

  return (
    <div className={`download-row download-${item.status}`}>
      <FileIcon className="download-icon" size={18} aria-hidden="true" />
      <div className="download-main">
        <span className="download-name" title={item.name}>{item.name}</span>
        <span className="download-info">
          {formatSize(item.size)} · {downloading ? `${percent}%` : t(`downloads.${item.status}`)}
        </span>
        {downloading && (
          <div
            className="download-bar"
            role="progressbar"
            aria-label={item.name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="download-bar-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      {downloading && (
        <button type="button" className="download-action" aria-label={t('downloads.cancel')} title={t('downloads.cancel')} onClick={() => cancelDownload(item.id)}>
          <X size={16} aria-hidden="true" />
        </button>
      )}
      {(item.status === 'failed' || item.status === 'canceled') && (
        <button type="button" className="download-action" aria-label={t('downloads.retry')} title={t('downloads.retry')} onClick={() => retryDownload(item.id)}>
          <RotateCcw size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default DownloadRow;
