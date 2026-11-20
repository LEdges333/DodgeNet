import React, { useState, useRef, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SPEEDS } from '../utils/speeds';
import '../App.css';

const MENU_WIDTH = 112;
const ITEM_HEIGHT = 36;
const MENU_PADDING = 6;
const MENU_HEIGHT = SPEEDS.length * ITEM_HEIGHT + 2 * MENU_PADDING;
const GAP = 6;
const MARGIN = 8;   // the panel never gets closer than this to the edge of the window

// The speed button of the player and the panel that slides out of it.
//
// The panel is drawn on top of the page (a portal, position: fixed) and not inside the message: the chat list
// clips everything that sticks out of it, and a message at the top of the list would hide the panel.
// It opens upwards when there is room above the button, downwards otherwise.
function SpeedMenu({ rate, onChange }) {
  const { t } = useTranslation();
  const [position, setPosition] = useState(null);       // null = closed
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const open = position !== null;

  const close = (returnFocus = false) => {
    setPosition(null);
    if (returnFocus) buttonRef.current?.focus();
  };

  const openMenu = () => {
    const button = buttonRef.current.getBoundingClientRect();
    const rtl = document.documentElement.dir === 'rtl';
    const above = button.top - MENU_HEIGHT - GAP >= MARGIN;
    const top = above
      ? button.top - MENU_HEIGHT - GAP
      : Math.min(button.bottom + GAP, window.innerHeight - MENU_HEIGHT - MARGIN);
    // the outer edge of the panel lines up with the outer edge of the button, then it is kept inside the window
    const wanted = rtl ? button.left : button.right - MENU_WIDTH;
    const left = Math.max(MARGIN, Math.min(wanted, window.innerWidth - MENU_WIDTH - MARGIN));
    setPosition({ top, left, above });
  };

  // A click anywhere else, or scrolling / resizing, closes it (the button may have moved away from the panel).
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) setPosition(null);
    };
    const onMove = () => setPosition(null);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);

  // The current speed gets the focus when the panel opens, so the keyboard works at once.
  useEffect(() => {
    if (open) menuRef.current?.querySelector('[aria-checked="true"]')?.focus();
  }, [open]);

  const onKeyDown = (event) => {
    const items = [...menuRef.current.querySelectorAll('[role="menuitemradio"]')];
    const index = items.indexOf(document.activeElement);
    const focus = (i) => items[(i + items.length) % items.length].focus();
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); focus(index + 1); break;
      case 'ArrowUp': event.preventDefault(); focus(index - 1); break;
      case 'Home': event.preventDefault(); focus(0); break;
      case 'End': event.preventDefault(); focus(items.length - 1); break;
      case 'Escape': event.preventDefault(); event.stopPropagation(); close(true); break;
      case 'Tab': close(); break;
      default:
    }
  };

  const choose = (speed) => {
    onChange(speed);
    close(true);
  };

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        className="audio-speed"
        onClick={() => (open ? close() : openMenu())}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('chat.voice.speed')}
        title={t('chat.voice.speed')}
      >
        {rate}×
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t('chat.voice.speed')}
          className={`speed-menu ${position.above ? 'opens-up' : 'opens-down'}`}
          style={{ top: position.top, left: position.left, width: MENU_WIDTH }}
          onKeyDown={onKeyDown}
        >
          {SPEEDS.map((speed) => (
            <button
              key={speed}
              type="button"
              role="menuitemradio"
              aria-checked={speed === rate}
              tabIndex={speed === rate ? 0 : -1}
              className="speed-menu-item"
              onClick={() => choose(speed)}
            >
              <span>{speed}×</span>
              {speed === rate && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}

export default SpeedMenu;
