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
 * Give the local time of a date as an ISO string with no UTC offset. The
 * grid needs this format: it moves a `Date` by the difference between its
 * offset and the offset of today.
 */
export const toLocalISOString = (date: Date): string =>
  new Date(localTime(date)).toISOString().slice(0, -1);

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
 * expected one: the original duration and the change on the grid.
 *
 * An event over the clock change can end at its local start time or before
 * it. After a drag out of that hour, no pair is possible. Then the end comes
 * from the expected duration, or from the original one if the expected
 * duration is not positive.
 */
export const instantsFromCalendar = (
  grid: EventInstants,
  original: EventInstants,
): EventInstants => {
  const localDuration = ({ start, end }: EventInstants) => localTime(end) - localTime(start);
  const elapsed = original.end.getTime() - original.start.getTime();
  const expected = elapsed + localDuration(grid) - localDuration(original);
  const errorOf = ({ start, end }: EventInstants) =>
    Math.abs(end.getTime() - start.getTime() - expected);

  const starts = instantsOf(grid.start, original.start);
  const ends = instantsOf(grid.end, original.end);
  const [first, ...others] = starts
    .flatMap((start) => ends.map((end) => ({ start, end })))
    .filter(({ start, end }) => end > start);
  if (!first) {
    const duration = expected > 0 ? expected : elapsed;
    return { start: starts[0], end: new Date(starts[0].getTime() + duration) };
  }
  return others.reduce((best, pair) => (errorOf(pair) < errorOf(best) ? pair : best), first);
};
