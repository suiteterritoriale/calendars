export const SLOT_HEIGHT = 24;
export const SLOT_DURATION = "00:30";
export const OPENING_TIME = "07:00";
// The library scrolls to half a slot above the opening time.
const OPENING_SCROLL_TOP = 13.5 * SLOT_HEIGHT;

/**
 * Center the current time in the time grid when it is out of view.
 *
 * It does nothing after a manual scroll, that is when the grid is neither at
 * the opening time nor at `lastScrollTop`, the last position set here.
 * Returns the position to pass as `lastScrollTop` to the next call.
 */
export const showCurrentTime = (
  container: HTMLElement,
  lastScrollTop: number | null,
): number | null => {
  const grid = container.querySelector<HTMLElement>(".ec-time-grid .ec-main");
  const marker = grid?.querySelector<HTMLElement>(".ec-now-indicator");
  const header = grid?.querySelector<HTMLElement>(".ec-header");
  if (!grid || !marker || !header) return lastScrollTop;

  const maxScrollTop = grid.scrollHeight - grid.clientHeight;
  const isAt = (top: number) => Math.abs(grid.scrollTop - Math.min(top, maxScrollTop)) <= 1;
  if (!isAt(OPENING_SCROLL_TOP) && (lastScrollTop === null || !isAt(lastScrollTop))) {
    return lastScrollTop;
  }

  // The header is sticky and covers the top of the grid.
  const viewTop = grid.getBoundingClientRect().top + header.offsetHeight;
  const viewHeight = grid.clientHeight - header.offsetHeight;
  const markerTop = marker.getBoundingClientRect().top - viewTop;
  if (markerTop >= 0 && markerTop < viewHeight) return lastScrollTop;

  grid.scrollTop += markerTop - viewHeight / 2;
  return grid.scrollTop;
};
