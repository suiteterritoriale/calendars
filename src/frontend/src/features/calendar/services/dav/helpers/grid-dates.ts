/** The real start and end of a timed event. */
export interface EventInstants {
  start: Date;
  end: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Give the local time of a date as a number, without its UTC offset. */
const localTime = (date: Date): number =>
  Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );

/**
 * Give the instants that have the local time of a grid date. An unchanged
 * date keeps its original instant. In the hour that occurs twice, the
 * grid date is the first instant, and the second one is possible too.
 */
const instantsOf = (gridDate: Date, original: Date): Date[] => {
  if (localTime(gridDate) === localTime(original)) return [original];
  const before = new Date(gridDate.getTime() - DAY_MS).getTimezoneOffset();
  const after = new Date(gridDate.getTime() + DAY_MS).getTimezoneOffset();
  const second = new Date(gridDate.getTime() + (after - before) * 60_000);
  if (after <= before || localTime(second) !== localTime(gridDate)) return [gridDate];
  // Prefer the second instant when the original is a second one.
  const firstTwin = new Date(original.getTime() - (after - before) * 60_000);
  const isSecond = localTime(firstTwin) === localTime(original);
  return isSecond ? [second, gridDate] : [gridDate, second];
};

/**
 * Give the real start and end of an event from the grid.
 *
 * The grid keeps local times without their UTC offset. Thus, a time in the
 * hour that occurs twice at the end of daylight saving time has two
 * instants. The result is the pair with the duration nearest to the
 * original one, or to the duration on the grid after a resize.
 *
 * An event over the clock change can end at its local start time or before
 * it. After a drag out of that hour, its end comes from the duration.
 */
export const instantsFromGrid = (grid: EventInstants, original: EventInstants): EventInstants => {
  const gridDuration = localTime(grid.end) - localTime(grid.start);
  const resized = gridDuration !== localTime(original.end) - localTime(original.start);
  const duration = resized ? gridDuration : original.end.getTime() - original.start.getTime();
  const errorOf = ({ start, end }: EventInstants) =>
    Math.abs(end.getTime() - start.getTime() - duration);

  const nearest = instantsOf(grid.start, original.start)
    .flatMap((start) => instantsOf(grid.end, original.end).map((end) => ({ start, end })))
    .reduce((best, pair) => (errorOf(pair) < errorOf(best) ? pair : best));
  if (resized || nearest.end > nearest.start) return nearest;
  return { start: nearest.start, end: new Date(nearest.start.getTime() + duration) };
};
