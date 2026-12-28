const DAY_START_HOUR = 7;
// The library draws one hour as two slots of 24px.
const HOUR_HEIGHT = 48;
// Day names and all-day row. The all-day row can grow, so round up.
const HEADER_HEIGHT = 100;

/**
 * Time at the top of the day and week views when they open: 7:00, or the
 * current time when it would be out of view.
 */
export const getInitialScrollTime = (now: Date, viewHeight: number): string => {
  const hour = now.getHours() + now.getMinutes() / 60;
  const visibleHours = (viewHeight - HEADER_HEIGHT) / HOUR_HEIGHT;
  if (hour >= DAY_START_HOUR && hour < DAY_START_HOUR + visibleHours) {
    return `${String(DAY_START_HOUR).padStart(2, "0")}:00`;
  }
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
};
