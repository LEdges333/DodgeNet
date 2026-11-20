import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { startEvents, stopEvents } from '../services/events';

// Starts the live events when somebody is logged in, stops them when nobody is, and restarts them when another
// person logs in. There is no login state in React in this app (the token is in localStorage), so the page address is
// used as the signal to look again: logging in and out always changes it.
function RealtimeBridge() {
  const location = useLocation();
  const current = useRef(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    const person = token ? localStorage.getItem('userId') : null;
    if (person === current.current) return;
    current.current = person;
    stopEvents();
    if (person) startEvents();
  }, [location.pathname]);

  useEffect(() => () => stopEvents(), []);
  return null;
}

export default RealtimeBridge;
