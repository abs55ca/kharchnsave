/**
 * Photo widths for phones with very sharp screens.
 *
 * A browser picks a photo's width from `sizes` times the screen's pixel
 * density, so a 3x phone downloads three times the pixels of the space the
 * photo fills (most mid-range Android phones are 2.75x, iPhones 3x). Beyond
 * 2x the difference can't be seen at arm's length, but the file is about
 * twice as big: on slow mobile data, a photo in one second instead of two.
 *
 * `sharpPhone(slot)` is a `sizes` entry for those phones that asks for about
 * 2x of the slot instead. Put it just before the phone value, e.g.
 * `(min-width: 768px) 33vw, ${sharpPhone("50vw")}, 50vw`. The full-screen
 * photo viewer doesn't use it: zooming in on a pair's condition gets every pixel.
 */
export const SHARP_PHONE = "(max-width: 767px) and (min-resolution: 2.5dppx)";

export function sharpPhone(slot: string) {
  return `${SHARP_PHONE} calc((${slot}) * 0.67)`;
}
