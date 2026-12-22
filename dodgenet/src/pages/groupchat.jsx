import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Send } from 'lucide-react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { getGroup, getGroupMessages, sendGroupMessage } from '../services/api';
import { onEvent } from '../services/events';
import { toast } from '../services/toast';
import { senderColor } from '../services/groups';
import { useSetting } from '../services/settings';
import Avatar from '../components/Avatar';
import '../App.css';

// A group chat (text only for now). Every message was written for this person as his own encrypted copy, see
// "Groups" in backend/app.py and sendGroupMessage() in services/api.js.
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
  const [pending, setPending] = useState([]);     // { localId, text, status: 'sending' | 'failed', error }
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
        const message = await sendGroupMessage(id, item.text);
        setPending((list) => list.filter((p) => p.localId !== item.localId));
        stickToBottom.current = true;
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
      } catch (error) {
        setPending((list) => list.map((p) => (p.localId === item.localId ? { ...p, status: 'failed', error: error.message } : p)));
      }
    });
  };

  const handleSend = () => {
    // Spaces alone are not a message.
    const text = input.trim() ? input : '';
    if (!text) return;
    setInput('');
    const item = { localId: ++lastLocalId.current, text, status: 'sending', error: null };
    stickToBottom.current = true;
    setPending((list) => [...list, item]);
    runSend(item);
  };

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
            const unreadable = msg.decrypt_failed || msg.unsupported || (!msg.text && (msg.files ?? []).length > 0);
            return (
              <div key={msg.id} data-message-id={msg.id} className={`message-row ${isMine ? 'send' : 'get'}`}>
                <div className={`message ${isMine ? 'message-send' : 'message-get'}${unreadable ? ' message-undecrypted' : ''}`}>
                  {showName && (
                    <div className="message-sender" style={{ color: senderColor(msg.sender_username) }}>{msg.sender_username}</div>
                  )}
                  {msg.decrypt_failed && t('chat.cannotDecrypt')}
                  {!msg.decrypt_failed && unreadable && t('chat.unsupported')}
                  {!msg.decrypt_failed && !unreadable && msg.text && <div className="message-text">{msg.text}</div>}
                </div>
              </div>
            );
          })}

          {pending.map((p) => (
            <div key={`pending-${p.localId}`} className="message-row send">
              <div className={`message message-send message-pending${p.status === 'failed' ? ' message-failed' : ''}`}>
                <div className="message-text">{p.text}</div>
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
        <div className="input-area">
          <input
            className="message-input"
            spellCheck={spellcheck}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={t('chat.placeholder')}
            onKeyDown={(event) => event.key === 'Enter' && handleSend()}
          />
          <button className="send-button" onClick={handleSend} aria-label={t('chat.send')} disabled={input.trim() === ''}>
            <Send />
          </button>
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
