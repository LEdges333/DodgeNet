import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Send, Paperclip, X, Mic, File as FileIcon } from 'lucide-react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { getGroup, getGroupMessages, sendGroupMessage } from '../services/api';
import { onEvent } from '../services/events';
import { toast } from '../services/toast';
import { senderColor } from '../services/groups';
import { useSetting } from '../services/settings';
import Avatar from '../components/Avatar';
import Attachment from '../components/Attachment';
import VoiceBar from '../components/VoiceBar';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import { formatSize, formatDuration } from '../utils/format';
import { MAX_FILE_SIZE, MAX_FILES_PER_MESSAGE } from '../services/envelope';
import '../App.css';

// The text for a recording problem. For a general failure the technical name is added in brackets, as in a personal chat.
function voiceErrorMessage(code = 'failed', detail = null) {
  return { key: `chat.voice.errors.${code}`, suffix: code === 'failed' && detail ? ` (${detail})` : '' };
}

// A group chat: text, files and voice messages, like a personal one. Every message was written for this person as his
// own encrypted copy, see "Groups" in backend/app.py and sendGroupMessage() in services/api.js; a file is uploaded once
// for the whole group and its key is in every copy.
function GroupChatView({ groupId }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const spellcheck = useSetting('spellcheck') === 'on';
  const myId = Number(localStorage.getItem('userId'));
  const id = Number(groupId);
  const valid = Number.isInteger(id) && id > 0;

  const [status, setStatus] = useState('loading');      // loading | ready | missing | error
  const [group, setGroup] = useState(null);
  const [messages, setMessages] = useState([]);
  const [membersOpen, setMembersOpen] = useState(false);
  const [input, setInput] = useState('');

  // Messages that are being sent or could not be sent are shown at the end like any message (as in a personal chat);
  // a failed one stays with its text and can be sent again.
  const [pending, setPending] = useState([]);     // { localId, text, files: File[], meta: [], status: 'sending' | 'failed', error }
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [attachError, setAttachError] = useState(null);   // { key, params, suffix }: a translation key, so it follows the language
  const fileInputRef = useRef(null);
  const sendQueue = useRef(Promise.resolve());
  const lastLocalId = useRef(0);

  // The newest message stays in view, unless the person has scrolled up to read old ones.
  const chatWindowRef = useRef(null);
  const stickToBottom = useRef(true);
  const handleScroll = () => {
    const el = chatWindowRef.current;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = chatWindowRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, pending, status]);

  // Loads the group and its messages, and keeps them fresh: a message or a change of the members arrives as an event;
  // after a lost connection everything is read again, in case something was missed.
  useEffect(() => {
    if (!valid) return undefined;
    let alive = true;
    const refresh = async (first) => {
      try {
        const details = await getGroup(id);
        const data = await getGroupMessages(id, details.members);
        if (!alive) return;
        setGroup(details);
        setStatus('ready');
        if (first) stickToBottom.current = true;
        // nothing new: keep the very same list, so nothing is drawn again
        setMessages((prev) => (prev.length === data.length && prev.every((m, i) => m.id === data[i].id) ? prev : data));
      } catch (error) {
        if (!alive) return;
        if (error.code === 'group_not_found') setStatus('missing');
        else if (first) setStatus('error');
      }
    };
    refresh(true);
    const same = (event) => String(event.group_id) === String(id);
    const unsubscribe = [
      onEvent('group-message', (event) => { if (same(event)) refresh(false); }),
      onEvent('group-changed', (event) => { if (same(event)) refresh(false); }),
      onEvent('group-removed', (event) => {
        if (!same(event)) return;
        toast.info(i18n.t('group.removed'));
        navigate('/');
      }),
      onEvent('resync', () => refresh(false)),
    ];
    return () => { alive = false; unsubscribe.forEach((off) => off()); };
  }, [id, valid, navigate]);

  // Sends one pending message. Messages go one after another, so they arrive in the order they were written.
  const runSend = (item) => {
    sendQueue.current = sendQueue.current.then(async () => {
      setPending((list) => list.map((p) => (p.localId === item.localId ? { ...p, status: 'sending', error: null } : p)));
      try {
        const message = await sendGroupMessage(id, item.text, item.files, item.meta);
        setPending((list) => list.filter((p) => p.localId !== item.localId));
        stickToBottom.current = true;
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
      } catch (error) {
        setPending((list) => list.map((p) => (p.localId === item.localId ? { ...p, status: 'failed', error: error.message } : p)));
      }
    });
  };

  // Puts a message in the chat as "sending" and starts sending it. `meta[i]` describes files[i] (a voice message).
  const enqueue = (text, files, meta = []) => {
    const item = { localId: ++lastLocalId.current, text, files, meta, status: 'sending', error: null };
    stickToBottom.current = true;
    setPending((list) => [...list, item]);
    runSend(item);
  };

  const handleSend = () => {
    // A message needs text or at least one file. Spaces alone are not a message.
    const text = input.trim() ? input : '';
    if (!text && attachedFiles.length === 0) return;
    // The field and the files are free again at once: the message now lives in the chat (as "sending").
    const files = attachedFiles;
    setInput('');
    setAttachedFiles([]);
    setAttachError(null);
    enqueue(text, files);
  };

  // Files chosen with the paperclip. Wrong ones are skipped with an explanation, the rest are kept.
  const handleFilesChosen = (event) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = '';   // so that the same file can be chosen again later
    setAttachError(null);
    const next = [...attachedFiles];
    for (const file of chosen) {
      if (file.size === 0) {
        setAttachError({ key: 'chat.errors.emptyFile', params: { name: file.name } });
      } else if (file.size > MAX_FILE_SIZE) {
        setAttachError({ key: 'chat.errors.fileTooLarge', params: { name: file.name, max: MAX_FILE_SIZE / (1024 * 1024) } });
      } else if (next.length >= MAX_FILES_PER_MESSAGE) {
        setAttachError({ key: 'chat.errors.tooManyFiles', params: { max: MAX_FILES_PER_MESSAGE } });
        break;
      } else {
        next.push(file);
      }
    }
    setAttachedFiles(next);
  };

  const removeFile = (index) => {
    setAttachError(null);
    setAttachedFiles((files) => files.filter((_, i) => i !== index));
  };

  // Voice messages: record, listen, send. The recording is an ordinary file marked as "voice".
  const voice = useVoiceRecorder();
  const startVoice = async () => {
    setAttachError(null);
    try {
      await voice.start();
    } catch (error) {
      setAttachError(voiceErrorMessage(error.code, error.detail));
    }
  };
  const sendVoice = (file, meta) => enqueue('', [file], [meta]);
  const voiceError = voice.error ? voiceErrorMessage(voice.error.code, voice.error.detail) : null;
  const shownError = attachError ?? voiceError;
  const canSend = input.trim() !== '' || attachedFiles.length > 0;

  const discardPending = (item) => setPending((list) => list.filter((p) => p.localId !== item.localId));

  if (!valid || status === 'missing') {
    return (
      <div className="chat-list">
        <p className="empty-text">{t('group.notFound')}</p>
        <Link to="/">{t('group.back')}</Link>
      </div>
    );
  }
  if (status === 'loading') {
    return <div className="chat-list"><p>{t('chatList.loading')}</p></div>;
  }
  if (status === 'error') {
    return (
      <div className="chat-list">
        <p className="error-text">{t('errors.loadGroup')}</p>
        <Link to="/">{t('group.back')}</Link>
      </div>
    );
  }

  return (
    <div className="messenger-card">
      <div className="chat-header">
        {/* a tap shows or hides the list of the members */}
        <div
          className="chat-header-peer clickable"
          role="button"
          tabIndex={0}
          aria-expanded={membersOpen}
          onClick={() => setMembersOpen((open) => !open)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              setMembersOpen((open) => !open);
            }
          }}
        >
          <Avatar userId={0} version={null} name={group.name} size={42} />
          <div className="chat-header-titles">
            <h2>{group.name}</h2>
            <span className="chat-header-subtitle">{t('group.members', { count: group.member_count })}</span>
          </div>
        </div>
      </div>

      {membersOpen && (
        <ul className="group-members">
          {group.members.map((member) => (
            <li key={member.id}>
              <Avatar userId={member.id} version={member.avatar_version} name={member.username} size={32} />
              <span>{member.username}{member.id === myId ? ` (${t('group.you')})` : ''}</span>
              {member.role === 'admin' && <span className="blocked-badge">{t('group.admin')}</span>}
            </li>
          ))}
        </ul>
      )}

      <div className="chat-window" ref={chatWindowRef} onScroll={handleScroll}>
        <div className="chat-messages">
          {messages.map((msg, index) => {
            const isMine = msg.sender_id === myId;
            // the name of the sender above the first message of a row of messages of one person
            const showName = !isMine && (index === 0 || messages[index - 1].sender_id !== msg.sender_id);
            const unreadable = msg.decrypt_failed || msg.unsupported;
            return (
              <div key={msg.id} data-message-id={msg.id} className={`message-row ${isMine ? 'send' : 'get'}`}>
                <div className={`message ${isMine ? 'message-send' : 'message-get'}${unreadable ? ' message-undecrypted' : ''}`}>
                  {showName && (
                    <div className="message-sender" style={{ color: senderColor(msg.sender_username) }}>{msg.sender_username}</div>
                  )}
                  {msg.decrypt_failed && t('chat.cannotDecrypt')}
                  {msg.unsupported && t('chat.unsupported')}
                  {!unreadable && msg.text && <div className="message-text">{msg.text}</div>}
                  {!unreadable && (msg.files ?? []).map((file) => <Attachment key={file.id} file={file} />)}
                </div>
              </div>
            );
          })}

          {pending.map((p) => (
            <div key={`pending-${p.localId}`} className="message-row send">
              <div className={`message message-send message-pending${p.status === 'failed' ? ' message-failed' : ''}`}>
                {p.text && <div className="message-text">{p.text}</div>}
                {p.files.map((file, i) => (
                  <div className="attachment" key={i}>
                    {p.meta?.[i]?.kind === 'voice' ? (
                      <div className="attachment-file">
                        <Mic size={18} aria-hidden="true" />
                        <span className="attachment-name">{t('chat.voice.message')}</span>
                        <span className="attachment-size">{formatDuration(p.meta[i].duration)}</span>
                      </div>
                    ) : (
                      <div className="attachment-file">
                        <FileIcon size={18} aria-hidden="true" />
                        <span className="attachment-name" title={file.name}>{file.name}</span>
                        <span className="attachment-size">{formatSize(file.size)}</span>
                      </div>
                    )}
                  </div>
                ))}
                <div className="message-status" role={p.status === 'failed' ? 'alert' : 'status'}>
                  {p.status === 'sending' ? t('chat.sending') : (
                    <>
                      <span>{t('chat.notSent')}{p.error ? `: ${p.error}` : ''}</span>
                      <button type="button" onClick={() => runSend(p)}>{t('chat.retry')}</button>
                      <button type="button" onClick={() => discardPending(p)}>{t('chat.discard')}</button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="composer">
        {(attachedFiles.length > 0 || shownError) && (
          <div className="attachment-bar">
            {attachedFiles.length > 0 && (
              <div className="attachment-chips">
                {attachedFiles.map((file, index) => (
                  <span className="attachment-chip" key={`${file.name}-${index}`}>
                    <span className="attachment-chip-name" title={file.name}>{file.name}</span>
                    <button
                      type="button"
                      className="attachment-chip-remove"
                      onClick={() => removeFile(index)}
                      aria-label={`${t('chat.removeFile')}: ${file.name}`}
                      title={t('chat.removeFile')}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {shownError && <p className="error-text">{t(shownError.key, shownError.params)}{shownError.suffix ?? ''}</p>}
          </div>
        )}

        <div className="input-area">
          {voice.phase !== 'idle' ? (
            <VoiceBar voice={voice} onSend={sendVoice} />
          ) : (
            <>
              <input ref={fileInputRef} type="file" multiple hidden onChange={handleFilesChosen} />
              <button
                type="button"
                className="attach-button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={t('chat.attach')}
                title={t('chat.attach')}
              >
                <Paperclip />
              </button>
              <input
                className="message-input"
                spellCheck={spellcheck}
                value={input}
                onChange={(event) => { setInput(event.target.value); voice.clearError(); }}
                placeholder={t('chat.placeholder')}
                onKeyDown={(event) => event.key === 'Enter' && handleSend()}
              />
              {canSend ? (
                <button className="send-button" onClick={handleSend} aria-label={t('chat.send')}>
                  <Send />
                </button>
              ) : (
                <button className="send-button mic-button" onClick={startVoice} aria-label={t('chat.voice.record')} title={t('chat.voice.record')}>
                  <Mic />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// One screen per group: the key makes the state start again when another group is opened.
function GroupChat() {
  const { groupId } = useParams();
  return <GroupChatView key={groupId} groupId={groupId} />;
}

export default GroupChat;
