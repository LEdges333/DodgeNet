// Friendly in-app notifications ("toasts") instead of the browser's alert().
//
// alert() always shows the address of the page ("localhost:5173 says ...") and blocks the whole page, so it looks
// like a technical message of the browser, not of the app. A toast is drawn by the app itself (components/Toaster.jsx),
// is translated, follows the light/dark theme and goes away on its own.
//
// It can be called from anywhere, also outside of React:
//   toast.success('Welcome!');   toast.error('Incorrect login or password');   toast.info('...');

const listeners = new Set();
let nextId = 1;

// How long a toast stays on the screen (ms). A problem stays longer: it needs more time to be read.
const DURATION = { success: 4000, info: 5000, error: 7000 };

function push(kind, text, options = {}) {
  if (!text) return null;
  const item = { id: nextId++, kind, text: String(text), duration: options.duration ?? DURATION[kind] };
  listeners.forEach((listener) => listener({ type: 'add', item }));
  return item.id;
}

export const toast = {
  success: (text, options) => push('success', text, options),
  error: (text, options) => push('error', text, options),
  info: (text, options) => push('info', text, options),
  dismiss: (id) => listeners.forEach((listener) => listener({ type: 'remove', id })),
};

// Used by Toaster. Returns the function that unsubscribes.
export function subscribeToasts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
