// Where a note's card goes over the Preview's page. Pure, so the edges are tested without a layout.

export const NOTE_CARD_W = 222
/** Kept between the card and the edge of the page area. */
export const NOTE_CARD_EDGE = 6
/** From the pin to the card: clears the pin's 18px badge. */
const PIN_GAP = 14

/** The card opens below its pin, above it when there is no room below, and otherwise as low as it
 *  fits. `maxHeight` is for a page area shorter than the card. `cardH` is the card's drawn height, 0
 *  before it has been measured: the card then starts at the top, because its text box takes focus
 *  at once and the browser scrolls the page area to a focused field that is outside it. */
export function noteCardPlace(pin: { x: number; y: number }, cardH: number, area: { w: number; h: number }): { left: number; top: number; maxHeight?: number } {
  const left = Math.max(NOTE_CARD_EDGE, Math.min(pin.x, area.w - NOTE_CARD_W - NOTE_CARD_EDGE))
  if (area.h <= 0) return { left, top: NOTE_CARD_EDGE }
  const maxHeight = Math.max(0, area.h - 2 * NOTE_CARD_EDGE)
  if (cardH <= 0) return { left, top: NOTE_CARD_EDGE, maxHeight }
  const h = Math.min(cardH, maxHeight)
  const lowest = area.h - h - NOTE_CARD_EDGE
  const below = pin.y + PIN_GAP
  const above = pin.y - PIN_GAP - h
  const top = below <= lowest ? below : above >= NOTE_CARD_EDGE ? above : lowest
  return { left, top: Math.max(NOTE_CARD_EDGE, top), maxHeight }
}
