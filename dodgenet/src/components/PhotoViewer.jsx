import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, MessageSquare, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { downloadAttachment } from '../services/api';
import { saveAttachment } from '../services/downloads';
import { formatDay } from '../services/shared';

const FOCUSABLE = 'button:not([disabled])';
const SWIPE_DISTANCE = 60;   // pixels

// A photo on the whole screen, with the arrows to the neighbours (the list is newest first: "previous" is a newer photo).
// The full photo is downloaded when it is opened (the person asked for it); while it comes, the tiny preview is shown.
//   items     the photos of the conversation, newest first: { key, messageId, time, file }
//   index     the shown one
function PhotoViewer({ items, index, onIndexChange, onClose, onShow }) {
  const { t, i18n } = useTranslation();
  const item = items[index];
  const { key, file } = item;
  const rootRef = useRef(null);
  const touchStart = useRef(null);
  const [attempt, setAttempt] = useState(0);
  // what was loaded, and for which try of which photo (a state of another photo or another try is never shown)
  const loadKey = `${key}#${attempt}`;
  const [loaded, setLoaded] = useState({ loadKey: null, url: null, progress: 0, failed: false });

  useEffect(() => {
    const controller = new AbortController();
    let url = null;
    downloadAttachment(file, {
      signal: controller.signal,
      onProgress: (progress) => setLoaded({ loadKey, url: null, progress, failed: false }),
    })
      .then((bytes) => {
        if (controller.signal.aborted) return;     // another photo was opened meanwhile
        url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
        setLoaded({ loadKey, url, progress: 1, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ loadKey, url: null, progress: 0, failed: true });
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, file, loadKey]);

  useEffect(() => { rootRef.current?.focus(); }, []);

  const current = loaded.loadKey === loadKey ? loaded : { url: null, progress: 0, failed: false };
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const hasPrevious = index > 0;
  const hasNext = index < items.length - 1;
  const goPrevious = useCallback(() => { if (hasPrevious) onIndexChange(items[index - 1].key); }, [hasPrevious, items, index, onIndexChange]);
  const goNext = useCallback(() => { if (hasNext) onIndexChange(items[index + 1].key); }, [hasNext, items, index, onIndexChange]);

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      (rtl ? goNext : goPrevious)();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      (rtl ? goPrevious : goNext)();
    } else if (event.key === 'Tab') {
      const nodes = Array.from(rootRef.current.querySelectorAll(FOCUSABLE));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === rootRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const onTouchEnd = (event) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (start === null) return;
    const distance = event.changedTouches[0].clientX - start;
    if (Math.abs(distance) < SWIPE_DISTANCE) return;
    // a swipe to the right shows what is on the left of the screen: the previous photo (the other way in RTL)
    if ((distance > 0) !== rtl) goPrevious();
    else goNext();
  };

  const percent = Math.round(current.progress * 100);

  return (
    <div
      className="photo-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
      onTouchStart={(event) => { touchStart.current = event.touches[0].clientX; }}
      onTouchEnd={onTouchEnd}
    >
      <div className="photo-viewer-bar">
        <div className="photo-viewer-title">
          <span className="photo-viewer-name">{file.name}</span>
          <span className="photo-viewer-meta">
            {formatDay(item.time, i18n.language)} · {t('contact.viewer.position', { current: index + 1, total: items.length })}
          </span>
        </div>
        <button type="button" className="photo-viewer-button" aria-label={t('contact.download')} title={t('contact.download')}
          onClick={() => saveAttachment(file, current.url ? { href: current.url } : {})}>
          <Download size={20} aria-hidden="true" />
        </button>
        <button type="button" className="photo-viewer-button" aria-label={t('contact.showInChat')} title={t('contact.showInChat')}
          onClick={() => onShow(item.messageId)}>
          <MessageSquare size={20} aria-hidden="true" />
        </button>
        <button type="button" className="photo-viewer-button" aria-label={t('contact.close')} title={t('contact.close')} onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="photo-viewer-stage" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <button type="button" className="photo-viewer-nav photo-viewer-previous" disabled={!hasPrevious} onClick={goPrevious}
          aria-label={t('contact.viewer.previous')} title={t('contact.viewer.previous')}>
          <ChevronLeft size={28} aria-hidden="true" />
        </button>

        {current.url && <img className="photo-viewer-image" src={current.url} alt={file.name} />}
        {!current.url && file.thumb && <img className="photo-viewer-image photo-viewer-preview" src={file.thumb} alt="" />}
        {!current.url && (
          <div className="photo-viewer-status" role="status">
            {current.failed ? (
              <>
                <span>{t('chat.fileError')}</span>
                <button type="button" className="photo-viewer-retry" onClick={() => setAttempt((n) => n + 1)}>{t('downloads.retry')}</button>
              </>
            ) : (
              <span>{t('chat.loadingFile')} {percent > 0 ? `${percent}%` : ''}</span>
            )}
          </div>
        )}

        <button type="button" className="photo-viewer-nav photo-viewer-next" disabled={!hasNext} onClick={goNext}
          aria-label={t('contact.viewer.next')} title={t('contact.viewer.next')}>
          <ChevronRight size={28} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default PhotoViewer;
