// Issue #1196 (ADR-184 decision 3): a phone photo is shrunk on the phone before it is sent. A camera picture is often 3 to 5 MB
// at 4000 px; the server keeps 1200 px at most (ADR-053), so sending more only costs the shop data and time on a weak
// connection. The picture is drawn at 1600 px on its long edge at most and sent as a JPEG; when the phone cannot (no canvas,
// an old browser, a picture it cannot decode) or the result is not smaller, the file goes as chosen and the server's checks
// are the same either way.

/** The long edge a picture is shrunk to before it is sent: above what the server keeps, so nothing is lost twice. */
export const SEND_EDGE = 1600;

/** A picture this small in bytes and in size is sent as it is. */
const SMALL_ENOUGH_BYTES = 600 * 1024;

/** The width and height of a picture of `width` by `height` that fits in `edge` on its long side, never larger. */
export function fitWithin(width: number, height: number, edge: number = SEND_EDGE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= edge || long <= 0) return { width, height };
  const scale = edge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The file to send: a smaller JPEG of the picture when the phone can make one, else the file as chosen. */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return file;
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const size = fitWithin(bitmap.width, bitmap.height);
    if (size.width === bitmap.width && file.size <= SMALL_ENOUGH_BYTES) {
      bitmap.close?.();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]*$/, '') || 'photo';
    return new File([blob], `${name}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}
