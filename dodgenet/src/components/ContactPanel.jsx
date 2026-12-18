import React, { useEffect, useMemo, useRef, useState } from 'react';
import { File as FileIcon, Image as ImageIcon, Link2, MessageSquare, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Avatar from './Avatar';
import Attachment from './Attachment';
import PhotoViewer from './PhotoViewer';
import { collectShared, formatDay, groupByMonth } from '../services/shared';
import { saveAttachment } from '../services/downloads';
import { formatSize } from '../utils/format';

const TABS = ['photos', 'files', 'audio', 'links'];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The panel of a contact (opened from the header of a chat): everything that was sent in this conversation, in the
// groups "photos", "files", "voice and sound", "links", and in each of them by month, the newest first.
// See services/shared.js. A photo opens on the whole screen (PhotoViewer.jsx).
//   onShow(messageId)  closes the panel and shows that message in the chat
function ContactPanel({ peer, messages, onClose, onShow }) {
  const { t, i18n } = useTranslation();
  const shared = useMemo(() => collectShared(messages), [messages]);
  const [tab, setTab] = useState(() => TABS.find((name) => shared[name].length > 0) ?? 'files');
  const panelRef = useRef(null);
  const closeRef = useRef(null);
  const openerRef = useRef(null);                      // the tile that opened the viewer, to give the focus back to it
  const [viewerKey, setViewerKey] = useState(null);    // the photo on the whole screen (by key, so a new message does not change it)
  const viewerIndex = viewerKey === null ? -1 : shared.photos.findIndex((item) => item.key === viewerKey);
  const openPhoto = (item) => { openerRef.current = document.activeElement; setViewerKey(item.key); };
  const closePhoto = () => { setViewerKey(null); openerRef.current?.focus(); };

  useEffect(() => { closeRef.current?.focus(); }, []);

  // Escape closes the panel; Tab stays inside it while it is open
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const nodes = Array.from(panelRef.current.querySelectorAll(FOCUSABLE));
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const groups = useMemo(() => groupByMonth(shared[tab], i18n.language), [shared, tab, i18n.language]);

  const showButton = (item) => (
    <button type="button" className="shared-action" onClick={() => onShow(item.messageId)}
      aria-label={t('contact.showInChat')} title={t('contact.showInChat')}>
      <MessageSquare size={18} aria-hidden="true" />
    </button>
  );

  const renderTile = (item) => (
    <button type="button" className="photo-tile" key={item.key} onClick={() => openPhoto(item)} title={item.file.name} aria-label={item.file.name}>
      {item.file.thumb
        ? <img src={item.file.thumb} alt="" loading="lazy" />
        : (
          <span className="photo-tile-empty">
            <ImageIcon size={22} aria-hidden="true" />
            <span>{formatSize(item.file.size)}</span>
          </span>
        )}
    </button>
  );

  const renderItem = (item) => {
    const day = formatDay(item.time, i18n.language);
    if (tab === 'files') {
      return (
        <div className="shared-row" key={item.key}>
          <button type="button" className="shared-main" onClick={() => saveAttachment(item.file)} title={t('contact.download')}>
            <FileIcon className="shared-icon" size={22} aria-hidden="true" />
            <span className="shared-text">
              <span className="shared-name">{item.file.name}</span>
              <span className="shared-meta">{formatSize(item.file.size)} · {day}</span>
            </span>
          </button>
          {showButton(item)}
        </div>
      );
    }
    if (tab === 'audio') {
      return (
        <div className="shared-row shared-audio" key={item.key}>
          <div className="shared-audio-player">
            {/* no download in advance here: the same sound is already in the chat, and a list of many would load them all */}
            <Attachment file={item.file} autoload={false} />
            <span className="shared-meta">{day}</span>
          </div>
          {showButton(item)}
        </div>
      );
    }
    return (
      <div className="shared-row" key={item.key}>
        <a className="shared-main" href={item.href} target="_blank" rel="noopener noreferrer">
          <Link2 className="shared-icon" size={22} aria-hidden="true" />
          <span className="shared-text">
            <span className="shared-name">{item.host}</span>
            <span className="shared-meta shared-url">{item.href}</span>
            <span className="shared-meta">{day}</span>
          </span>
        </a>
        {showButton(item)}
      </div>
    );
  };

  return (
    <>
    <div className="contact-panel-backdrop" onClick={onClose}>
      <aside
        className="contact-panel"
        role="dialog"
        aria-modal="true"
        aria-label={peer.username}
        ref={panelRef}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="contact-panel-top">
          <Avatar userId={peer.id} version={peer.avatar_version} name={peer.username} size={56} />
          <h2>{peer.username}</h2>
          <button type="button" ref={closeRef} className="header-icon-button" onClick={onClose}
            aria-label={t('contact.close')} title={t('contact.close')}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="contact-tabs" role="tablist">
          {TABS.map((name) => (
            <button key={name} type="button" role="tab" aria-selected={tab === name}
              className={`contact-tab${tab === name ? ' active' : ''}`} onClick={() => setTab(name)}>
              {t(`contact.tabs.${name}`)} <span className="contact-tab-count">{shared[name].length}</span>
            </button>
          ))}
        </div>

        <div className="contact-panel-body" role="tabpanel">
          {groups.length === 0 && <p className="contact-empty">{t('contact.empty')}</p>}
          {groups.map((group) => (
            <section key={group.key} className="shared-group">
              {group.label && <h3 className="shared-month">{group.label}</h3>}
              {tab === 'photos'
                ? <div className="photo-grid">{group.items.map(renderTile)}</div>
                : group.items.map(renderItem)}
            </section>
          ))}
        </div>
      </aside>
    </div>

    {viewerIndex >= 0 && (
      <PhotoViewer
        items={shared.photos}
        index={viewerIndex}
        onIndexChange={setViewerKey}
        onClose={closePhoto}
        onShow={onShow}
      />
    )}
    </>
  );
}

export default ContactPanel;
