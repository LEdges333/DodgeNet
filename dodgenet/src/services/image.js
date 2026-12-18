// Preparing pictures in the browser: a profile photo (any picture -> a square 256x256 WebP or JPEG) and the tiny preview
// of a photo that goes into a message (makeThumbnail below).
// The server only ever receives this small re-encoded image. Re-encoding also removes everything
// that was hidden in the original file (camera model, GPS position, ...), which is good for privacy.

export const AVATAR_SIZE = 256;
export const MAX_AVATAR_SOURCE_BYTES = 10 * 1024 * 1024; // do not even try to open bigger pictures

function imageError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

// Throws an error with code 'not_image', 'too_large' or 'unreadable'.
export async function makeAvatarBlob(file) {
  if (!file.type.startsWith('image/')) throw imageError('not_image');
  if (file.size > MAX_AVATAR_SOURCE_BYTES) throw imageError('too_large');

  let bitmap;
  try {
    // "from-image": rotate the picture the way the camera says (a phone photo is often stored sideways)
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw imageError('unreadable'); // broken file, or a format this browser cannot open (for example HEIC)
  }

  // take the biggest square from the middle of the picture
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  bitmap.close?.();

  let blob = await canvasToBlob(canvas, 'image/webp', 0.85);
  if (!blob || blob.type !== 'image/webp') {
    // this browser cannot write WebP (it silently gives PNG): use JPEG, on a white background
    // (JPEG has no transparency)
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    blob = await canvasToBlob(canvas, 'image/jpeg', 0.88);
  }
  if (!blob) throw imageError('unreadable');
  return blob;
}

// A tiny preview of a photo for the message envelope (see "thumb" in envelope.js): the longest side is 160 pixels, the
// result is a "data:image/webp;base64,..." (JPEG where WebP cannot be written) address of at most THUMB_BUDGET characters.
// Re-encoding drops everything that was hidden in the original (camera, GPS). Returns null when no preview could be made:
// the photo is then sent without it, which is only less convenient, not wrong.
export const THUMB_SIDES = [160, 120, 80];
export const THUMB_QUALITIES = [0.7, 0.5];
export const THUMB_BUDGET = 16 * 1024;

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function renderThumb(bitmap, side, type, quality) {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  if (type === 'image/jpeg') {
    context.fillStyle = '#ffffff';            // JPEG has no transparency
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas, type, quality);
}

export async function makeThumbnail(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return null;   // a broken file, or a format this browser cannot open
  }
  try {
    let type = 'image/webp';
    for (const side of THUMB_SIDES) {
      for (const quality of THUMB_QUALITIES) {
        let blob = await renderThumb(bitmap, side, type, quality);
        if (blob && blob.type !== type && type === 'image/webp') {
          // this browser cannot write WebP (it silently gives PNG): JPEG from now on
          type = 'image/jpeg';
          blob = await renderThumb(bitmap, side, type, quality);
        }
        if (!blob || blob.type !== type) return null;
        const address = await blobToDataUrl(blob);
        if (address.length <= THUMB_BUDGET) return address;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}
