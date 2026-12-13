/** Largest thumbnail we keep. The client sends about 160px square, which is well under this. */
export const AVATAR_MAX_BYTES = 60_000;

/**
 * Turns the client's base64 thumbnail into bytes we are willing to store: a real JPEG (FF D8 FF ... FF D9), within size.
 * Returns null for anything else, so a bad photo never blocks identity verification.
 */
export function decodeAvatar(b64: string | undefined): Buffer | null {
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 100 || buf.length > AVATAR_MAX_BYTES) return null;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
  return jpeg ? buf : null;
}
