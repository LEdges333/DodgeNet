import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

// The search bar under the header of a chat. The first result is the newest one, like in Telegram:
// "up" goes to older messages, "down" to newer ones. Enter = up, Shift+Enter = down, Escape closes the bar.
//   position  the number of the shown result, 1 = the newest
function ChatSearch({ query, onQueryChange, total, position, onOlder, onNewer, onClose }) {
  const { t } = useTranslation();
  const inputRef = useRef(null);
  const hasQuery = query.trim() !== '';

  useEffect(() => { inputRef.current?.focus(); }, []);

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      (event.shiftKey ? onNewer : onOlder)();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div className="chat-search" role="search">
      <Search className="chat-search-icon" size={18} aria-hidden="true" />
      <input
        ref={inputRef}
        className="chat-search-input"
        type="text"
        value={query}
        placeholder={t('chat.search.placeholder')}
        aria-label={t('chat.search.placeholder')}
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <span className="chat-search-count" role="status">
        {hasQuery && (total > 0 ? t('chat.search.position', { current: position, total }) : t('chat.search.none'))}
      </span>
      <button type="button" className="header-icon-button chat-search-button" disabled={total === 0} onClick={onOlder}
        aria-label={t('chat.search.older')} title={t('chat.search.older')}>
        <ChevronUp size={20} aria-hidden="true" />
      </button>
      <button type="button" className="header-icon-button chat-search-button" disabled={total === 0} onClick={onNewer}
        aria-label={t('chat.search.newer')} title={t('chat.search.newer')}>
        <ChevronDown size={20} aria-hidden="true" />
      </button>
      <button type="button" className="header-icon-button chat-search-button" onClick={onClose}
        aria-label={t('chat.search.close')} title={t('chat.search.close')}>
        <X size={20} aria-hidden="true" />
      </button>
    </div>
  );
}

export default ChatSearch;
