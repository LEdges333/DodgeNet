import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { subscribeToasts, toast } from '../services/toast';
import { useDownloads } from '../services/downloads';
import DownloadRow from './DownloadRow';

const MAX_VISIBLE = 3;

const ICONS = { success: CircleCheck, error: CircleAlert, info: Info };

function Toast({ item, closeLabel }) {
  const timer = useRef(null);
  const { id, kind, text, duration } = item;
  const Icon = ICONS[kind] ?? Info;

  const stop = useCallback(() => clearTimeout(timer.current), []);
  const start = useCallback(() => {
    stop();
    timer.current = setTimeout(() => toast.dismiss(id), duration);
  }, [id, duration, stop]);

  useEffect(() => {
    start();
    return stop;
  }, [start, stop]);

  return (
    // The timer is paused while the person reads (mouse over, or the keyboard focus inside).
    <div
      className={`toast toast-${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={stop}
      onMouseLeave={start}
      onFocus={stop}
      onBlur={start}
    >
      <Icon className="toast-icon" size={20} aria-hidden="true" />
      <span className="toast-text">{text}</span>
      <button type="button" className="toast-close" aria-label={closeLabel} onClick={() => toast.dismiss(id)}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

// Shows the notifications of services/toast.js and, above them, the files that are being downloaded right now
// (with the progress and a cancel button; the whole list is in Settings -> Data). Mounted once, in main.jsx,
// so it survives every change of the page (for example "Welcome!" is shown right after the move from the login page to the chats).
function Toaster() {
  const { t } = useTranslation();
  const [items, setItems] = useState([]);
  const active = useDownloads().filter((download) => download.status === 'downloading');

  useEffect(() => subscribeToasts((event) => {
    if (event.type === 'remove') {
      setItems((list) => list.filter((item) => item.id !== event.id));
      return;
    }
    setItems((list) => {
      // The same text again (a second click on "Sign in" with a wrong password) replaces the old toast, no pile of copies.
      const rest = list.filter((item) => !(item.kind === event.item.kind && item.text === event.item.text));
      return [...rest, event.item].slice(-MAX_VISIBLE);
    });
  }), []);

  if (items.length === 0 && active.length === 0) return null;

  return (
    <div className="toast-region">
      {active.length > 0 && (
        <div className="downloads-card" aria-label={t('downloads.title')}>
          {active.map((download) => (
            <DownloadRow key={download.id} item={download} />
          ))}
        </div>
      )}
      {items.map((item) => (
        <Toast key={item.id} item={item} closeLabel={t('toast.close')} />
      ))}
    </div>
  );
}

export default Toaster;
