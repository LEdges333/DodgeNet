import React, { useState, useEffect, useRef, useCallback } from 'react';
import { File as FileIcon, Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { downloadAttachment } from '../services/api';
import { isInlineImage, isInlineAudio } from '../services/envelope';
import AudioPlayer from './AudioPlayer';
import { formatSize } from '../utils/format';
import { shouldAutoload } from '../services/autoload';
import '../App.css';

// One attached file inside a message bubble.
// Photos (jpeg, png, gif, webp) are shown in the chat, sound (voice messages and sound files) gets a player;
// every other file is only offered for download.
// The file is downloaded and decrypted in the browser; the name, type and size come from the
// encrypted message envelope (already validated), never from the server.
function Attachment({ file }) {
  const { t } = useTranslation();
  const isImage = isInlineImage(file);
  const isAudio = !isImage && isInlineAudio(file);

  const [imageUrl, setImageUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  // Whether this file is downloaded by itself is decided once, when the message appears (Settings -> Data): a photo that
  // is already shown does not vanish when the battery gets low a minute later. Otherwise it waits for a tap.
  const [auto] = useState(() => shouldAutoload(isImage ? 'images' : 'audio', file.size));
  const [requested, setRequested] = useState(false);
  const wanted = auto || requested;

  // A photo is downloaded by itself (or after the tap). The object URL is created and released by the same effect.
  useEffect(() => {
    if (!isImage || !wanted) return undefined;

    let cancelled = false;
    let objectUrl = null;

    downloadAttachment(file)
      .then((bytes) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
        setImageUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, isImage, wanted]);

  // Sound is downloaded when the person presses play (or download), or earlier, by itself, if the settings allow it
  // for a file of this size. The download is started once: the preload and a press on "play" share it.
  const audioUrl = useRef(null);
  const audioLoading = useRef(null);
  const gone = useRef(false);
  const getAudioUrl = useCallback(() => {
    if (!audioLoading.current) {
      audioLoading.current = downloadAttachment(file)
        .then((bytes) => {
          if (gone.current) throw new Error('closed');   // the message left the screen meanwhile
          if (!audioUrl.current) audioUrl.current = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
          return audioUrl.current;
        })
        .catch((error) => {
          audioLoading.current = null;                   // the next press on "play" tries again
          throw error;
        });
    }
    return audioLoading.current;
  }, [file]);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
      audioUrl.current = null;
      audioLoading.current = null;
    };
  }, []);
  useEffect(() => {
    if (isAudio && auto) getAudioUrl().catch(() => {});   // a failure shows itself when the person presses play
  }, [isAudio, auto, getAudioUrl]);

  const handleDownload = async () => {
    setBusy(true);
    setFailed(false);
    try {
      let href = imageUrl ?? audioUrl.current;
      let temporary = false;
      if (!href) {
        // Not an octet-stream blob of the sender's choosing: whatever the type says, it is saved as a file.
        const bytes = await downloadAttachment(file);
        href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        temporary = true;
      }
      const link = document.createElement('a');
      link.href = href;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      if (temporary) setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (isAudio) {
    return (
      <div className="attachment">
        <AudioPlayer
          voice={file.kind === 'voice'}
          label={file.kind === 'voice' ? t('chat.voice.message') : file.name}
          duration={file.duration ?? 0}
          mime={file.mime}
          getUrl={getAudioUrl}
          onDownload={handleDownload}
          downloading={busy}
        />
        {failed && <p className="attachment-note">{t('chat.fileError')}</p>}
      </div>
    );
  }

  return (
    <div className="attachment">
      {isImage && imageUrl && <img className="attachment-image" src={imageUrl} alt={file.name} />}
      {isImage && !wanted && (
        <button type="button" className="attachment-placeholder" onClick={() => setRequested(true)}>
          <Download size={20} aria-hidden="true" />
          <span>{t('chat.tapToLoad')}</span>
          <span className="attachment-size">{formatSize(file.size)}</span>
        </button>
      )}
      {isImage && wanted && !imageUrl && !failed && <p className="attachment-note">{t('chat.loadingFile')}</p>}

      <div className="attachment-file">
        <FileIcon size={18} aria-hidden="true" />
        <span className="attachment-name" title={file.name}>{file.name}</span>
        <span className="attachment-size">{formatSize(file.size)}</span>
        <button
          type="button"
          className="attachment-download"
          onClick={handleDownload}
          disabled={busy}
          aria-label={`${t('chat.download')}: ${file.name}`}
          title={t('chat.download')}
        >
          <Download size={16} aria-hidden="true" />
        </button>
      </div>

      {failed && <p className="attachment-note">{t('chat.fileError')}</p>}
    </div>
  );
}

export default Attachment;
