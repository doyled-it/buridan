/**
 * The starter sheet's detents. At normal text it opens at three quarters like the form. At large text the
 * card sits above a pinned Keep, Skip, Back and Done area that is itself tall, so the three-quarter
 * sheet leaves no room for the card; it opens at full height instead.
 */
export function starterSheetDetents(largeText: boolean): number[] {
  return largeText ? [1] : [0.75, 1];
}
