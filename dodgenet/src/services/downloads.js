import { useSyncExternalStore } from 'react';
import i18n from '../i18n';
import { downloadAttachment } from './api';
import { getSetting } from './settings';
import { toast } from './toast';

// Saving an attachment to the device, and the list of what is being saved or was saved in this session.
//
// Two ways to save, chosen in Settings -> Data:
//   "browser"  the file goes to the downloads folder of the browser (an <a download> link; works everywhere);
//   "ask"      the person chooses the place and the name for every file (showSaveFilePicker; Chromium on a computer only,
//              in other browsers the first way is used).
//
// The list lives only in memory: a file cannot be "remembered" by a page, and a list of old names helps nobody after a reload.

const MAX_ITEMS = 20;

let items = [];                 // newest first; every change makes a new array (useSyncExternalStore needs it)
let nextId = 1;
const controllers = new Map();  // id -> AbortController of a running download
const listeners = new Set();

function emit() {
  listeners.forEach((listener) => listener());
}

function update(id, patch) {
  items = items.map((item) => (item.id === id ? { ...item, ...patch } : item));
  emit();
}

export function canChooseLocation() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

export function getDownloads() {
  return items;
}

export function useDownloads() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getDownloads,
  );
}

export function cancelDownload(id) {
  controllers.get(id)?.abort();
}

export function clearFinished() {
  items = items.filter((item) => item.status === 'downloading');
  emit();
}

export function retryDownload(id) {
  const item = items.find((entry) => entry.id === id);
  if (item && item.status !== 'downloading') saveAttachment(item.file, { itemId: id });
}

function saveWithLink(href, name) {
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// Never throws: the result is shown to the person (the list, a notification).
//   href    the address of a file that is already downloaded and decrypted (a photo or a sound that is on the screen)
//   itemId  a try again for an item of the list
export async function saveAttachment(file, { href, itemId } = {}) {
  if (items.some((item) => item.file.id === file.id && item.status === 'downloading')) return;

  // The place is asked first: the browser allows the window only right after the tap, not after a long download.
  let handle = null;
  if (getSetting('save-mode') === 'ask' && canChooseLocation()) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: file.name });
    } catch (error) {
      if (error?.name === 'AbortError') return;   // the person closed the window: nothing to do
      handle = null;                              // the browser refused (a policy, a frame): the usual way
    }
  }

  const id = itemId ?? nextId++;
  const controller = new AbortController();
  controllers.set(id, controller);
  const entry = { id, file, name: file.name, size: file.size, status: 'downloading', progress: 0 };
  items = itemId
    ? items.map((item) => (item.id === id ? entry : item))
    : [entry, ...items].slice(0, MAX_ITEMS);
  emit();

  let temporary = null;
  try {
    let data = null;     // what goes to the chosen place
    let address = href;  // what goes to the downloads folder
    if (!href) {
      let last = 0;
      const bytes = await downloadAttachment(file, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (fraction - last >= 0.01 || fraction === 1) {   // a redraw per percent is enough
            last = fraction;
            update(id, { progress: fraction });
          }
        },
      });
      // Not a blob of the sender's choosing: whatever the type says, it is saved as a file.
      data = new Blob([bytes], { type: 'application/octet-stream' });
      address = temporary = URL.createObjectURL(data);
    }
    if (controller.signal.aborted) throw new Error('cancelled');   // cancelled while the file was being decrypted

    if (handle) {
      try {
        if (!data) data = await (await fetch(href)).blob();
        const writable = await handle.createWritable();
        try {
          await writable.write(data);
          await writable.close();
        } catch (error) {
          await writable.abort().catch(() => {});
          throw error;
        }
      } catch (error) {
        console.error('Saving to the chosen place failed:', error);
        throw new Error(i18n.t('downloads.writeFailed'));
      }
    } else {
      saveWithLink(address, file.name);
    }

    update(id, { status: 'done', progress: 1 });
    toast.success(i18n.t('downloads.saved', { name: file.name }));
  } catch (error) {
    if (controller.signal.aborted) {
      update(id, { status: 'canceled' });
    } else {
      update(id, { status: 'failed' });
      toast.error(error.message || i18n.t('chat.fileError'));
    }
  } finally {
    controllers.delete(id);
    if (temporary) setTimeout(() => URL.revokeObjectURL(temporary), 1000);
  }
}
