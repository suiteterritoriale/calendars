import { getEventEnd, type IcsDateObject, type IcsEvent, type IcsRecurrenceRule } from "ts-ics";

import { wallClock } from "./series";
import { fromWallClock, instantsAt, toWallClock } from "./timezone";

/** The times of a form, as wall-clock times in UTC fields ("fake UTC"). */
export interface FormTimes {
  start: IcsDateObject;
  end?: IcsEvent["end"] | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

const dayOf = (wall: Date): number => Math.floor(wall.getTime() / DAY_MS);
const timeOfDay = (wall: Date): number => wall.getTime() - dayOf(wall) * DAY_MS;
const wallOf = (value: IcsDateObject): Date => value.local?.date ?? value.date;

const sameTime = (a?: IcsDateObject | null, b?: IcsDateObject | null): boolean =>
  a?.type === b?.type && a?.date.getTime() === b?.date.getTime();

export const sameTimes = (a: FormTimes, b: FormTimes): boolean =>
  sameTime(a.start, b.start) && a.end?.date.getTime() === b.end?.date.getTime();

/** Put the edited times back on the day that the form first showed. */
export const withoutDayChange = (shown: FormTimes, edited: IcsEvent): IcsEvent => {
  const ms = (dayOf(shown.start.date) - dayOf(edited.start.date)) * DAY_MS;
  if (ms === 0) return edited;
  const move = (value: IcsDateObject): IcsDateObject => {
    const date = new Date(value.date.getTime() + ms);
    return { ...value, date, local: value.local && { ...value.local, date } };
  };
  return { ...edited, start: move(edited.start), end: edited.end && move(edited.end) } as IcsEvent;
};

/** Give the instant that a reader finds: the first one in a repeated hour. */
const readInstant = ({ date, local }: IcsDateObject): number =>
  (local ? instantsAt(local.date, local.timezone)[0] : date).getTime();

/** Give a value the instant `ms`, in its own format. */
const atInstant = (value: IcsDateObject, ms: number): IcsDateObject => {
  const date = new Date(ms);
  return {
    ...value,
    date,
    local: value.local && { ...value.local, date: toWallClock(date, value.local.timezone) },
  };
};

/**
 * Throw for an end before the start, or for times that do not keep their
 * duration in the file. A time with a timezone cannot tell the second of
 * two repeated hours from the first.
 */
const checkDuration = (start: IcsDateObject, end: IcsDateObject, duration?: number): void => {
  const written = readInstant(end) - readInstant(start);
  if (written < 0 || written !== (duration ?? written)) {
    throw new Error("Cannot write the times of the event");
  }
};

/** Move a date by wall-clock time, in its own timezone. */
const moveBy = (value: IcsDateObject, ms: number): IcsDateObject => {
  if (!value.local) return { ...value, date: new Date(value.date.getTime() + ms) };
  const wall = new Date(value.local.date.getTime() + ms);
  return {
    ...value,
    date: fromWallClock(wall, value.local.timezone),
    local: { ...value.local, date: wall },
  };
};

/** Tell if the rule sets the time of day, for example with BYHOUR. */
const setsTime = ({ byHour, byMinute, bySecond }: IcsRecurrenceRule): boolean =>
  [byHour, byMinute, bySecond].some((values) => values && values.length > 0);

/**
 * Move the weekdays of a rule with its start. Throw for a rule that has no
 * equivalent on the new day, such as the last Sunday of the month.
 */
const moveWeekdays = (rule: IcsRecurrenceRule, days: number): IcsRecurrenceRule => {
  if (days === 0) return rule;
  const { frequency, interval, count: _count, until: _until, workweekStart: _wkst, ...by } = rule;
  const parts = Object.entries(by).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v != null));
  // A month can lack the new day, so a monthly rule can lose dates.
  const keepsDates = frequency === "DAILY" || frequency === "WEEKLY";
  if (parts.length === 0 && keepsDates) return rule;

  const { byDay } = rule;
  // With an interval of weeks, a day that changes week changes its dates.
  const keepsWeeks = (interval ?? 1) === 1 || byDay?.length === 1;
  if (parts.length !== 1 || !byDay || frequency !== "WEEKLY" || !keepsWeeks) {
    throw new Error("Cannot move the recurrence rule to another day");
  }
  return {
    ...rule,
    byDay: byDay.map((value) => ({
      ...value,
      day: WEEKDAYS[(((WEEKDAYS.indexOf(value.day) + days) % 7) + 7) % 7],
    })),
  };
};

/**
 * Move UNTIL with the start, so that the series keeps its last occurrence.
 * Keep the value when it still ends the series on the right day.
 */
const moveUntil = (
  until: IcsDateObject,
  from: IcsDateObject,
  to: IcsDateObject,
  days: number,
): IcsDateObject => {
  const wall = wallClock(until, from.local?.timezone);
  const lastDayAt = (start: Date) => dayOf(new Date(wall.getTime() - timeOfDay(start)));
  const isDate = until.type === "DATE";
  const lastDay = (isDate ? dayOf(wall) : lastDayAt(wallOf(from))) + days;
  if (to.type === "DATE" || (isDate && from.type === to.type)) {
    return { type: "DATE", date: new Date(lastDay * DAY_MS) };
  }
  if (!isDate && lastDayAt(wallOf(to)) === lastDay) return until;
  const last = new Date(lastDay * DAY_MS + timeOfDay(wallOf(to)));
  return { type: "DATE-TIME", date: fromWallClock(last, to.local?.timezone ?? "UTC") };
};

/** Give the instants of a time of the form, which is in `timezone`. */
const instantsOf = ({ type, date }: IcsDateObject, timezone: string): Date[] =>
  type === "DATE" ? [date] : instantsAt(date, timezone);

/**
 * Give the instants and the durations of the times of the form. The form
 * does not tell which of two repeated hours it shows. `isStoredStart` and
 * the duration of `stored` do.
 */
const resolveEdit = (
  stored: IcsEvent,
  shown: FormTimes,
  edited: FormTimes,
  timezone: string,
  isStoredStart: (instant: Date) => boolean,
) => {
  const shownStarts = instantsOf(shown.start, timezone);
  const shownStart = shownStarts.find(isStoredStart) ?? shownStarts[0];
  const editedStart = sameTime(shown.start, edited.start)
    ? shownStart
    : instantsOf(edited.start, timezone)[0];

  const durationFrom = (from: Date, to: FormTimes["end"], usual?: number): number | undefined => {
    const durations =
      to && instantsOf(to, timezone).map((instant) => instant.getTime() - from.getTime());
    return (
      durations?.find((ms) => ms === usual) ?? durations?.find((ms) => ms > 0) ?? durations?.[0]
    );
  };
  const storedDuration =
    stored.end || stored.duration
      ? getEventEnd(stored).getTime() - stored.start.date.getTime()
      : undefined;
  const shownDuration = durationFrom(shownStart, shown.end, storedDuration);
  const editedDuration = durationFrom(editedStart, edited.end, shownDuration);
  return { shownStart, editedStart, shownDuration, editedDuration };
};

/** Give the new times of an occurrence that has its own times. */
export const editedOccurrence = (
  override: IcsEvent,
  shown: FormTimes,
  edited: IcsEvent,
  timezone: string,
): Pick<IcsEvent, "start" | "end"> => {
  const { editedStart, editedDuration } = resolveEdit(
    override,
    shown,
    edited,
    timezone,
    (instant) => instant.getTime() === override.start.date.getTime(),
  );
  // Keep the stored format, except when it cannot tell the new start.
  const inFormat = atInstant(override.start, editedStart.getTime());
  const keepsFormat =
    override.start.type === edited.start.type && readInstant(inFormat) === editedStart.getTime();
  const newStart = keepsFormat ? inFormat : edited.start;
  const start = sameTime(shown.start, edited.start) ? override.start : newStart;
  if (editedDuration === undefined) return { start, end: undefined };

  const end = atInstant(start, readInstant(start) + editedDuration);
  checkDuration(start, end, editedDuration);
  return { start, end };
};

/**
 * Apply to a series the time change from `shown` to `edited`, in
 * `timezone`. The form can show any occurrence, so the series takes the
 * change of the time of day and of the duration, not the date. It keeps its
 * own timezone, so that its rule keeps its meaning.
 *
 * `override` is the stored event of an occurrence that has its own times. A
 * new start then applies from its original date, not from the time shown.
 *
 * A duration is the time between two instants, as in RFC 5545. Thus, it
 * stays correct when an occurrence goes over a DST change.
 */
export const withTimeEdit = (
  master: IcsEvent,
  shown: FormTimes,
  edited: IcsEvent,
  timezone: string,
  override?: IcsEvent,
): IcsEvent => {
  const { start, end, duration } = master;
  if (sameTimes(shown, edited)) return { ...edited, start, end, duration } as IcsEvent;
  // An all-day occurrence of a timed series gives no time for the series.
  if (shown.start.type === edited.start.type && shown.start.type !== start.type) {
    throw new Error("Cannot apply the times of this occurrence to the series");
  }

  // The offset between the two timezones can change during the day of the
  // occurrence. Thus, compare the times in the timezone of the series.
  const inSeries = (instant: Date, { type }: IcsDateObject): Date =>
    type === "DATE" ? instant : toWallClock(instant, start.local?.timezone ?? "UTC");

  const startWall = wallOf(start);
  const movesStart = !sameTime(shown.start, edited.start);

  const { shownStart, shownDuration, editedDuration } = resolveEdit(
    override ?? master,
    shown,
    edited,
    timezone,
    (instant) =>
      override
        ? instant.getTime() === override.start.date.getTime()
        : timeOfDay(inSeries(instant, shown.start)) === timeOfDay(startWall),
  );

  const original = movesStart ? override?.recurrenceId?.value : undefined;
  const originWall = inSeries(original?.date ?? shownStart, original ?? shown.start);
  const originDay = dayOf(original ? wallClock(original, timezone) : shown.start.date);

  const withStart = (
    newStart: IcsDateObject,
    times: Pick<IcsEvent, "end" | "duration">,
    days: number,
  ): IcsEvent => {
    const changesTime =
      newStart.type !== start.type || timeOfDay(wallOf(newStart)) !== timeOfDay(startWall);
    if (changesTime && edited.recurrenceRule && setsTime(edited.recurrenceRule)) {
      throw new Error("Cannot move the recurrence rule to another time");
    }
    const rule = edited.recurrenceRule && moveWeekdays(edited.recurrenceRule, days);
    const until = rule?.until;
    // An UNTIL that the user just picked already applies to the new times.
    const isStored =
      until?.date.getTime() === master.recurrenceRule?.until?.date.getTime() &&
      until?.type === master.recurrenceRule?.until?.type;
    return {
      ...edited,
      start: newStart,
      ...times,
      recurrenceRule:
        until && isStored ? { ...rule, until: moveUntil(until, start, newStart, days) } : rule,
    } as IcsEvent;
  };

  if (start.type !== edited.start.type) {
    // The new days are the days that the form showed.
    const days = originDay - dayOf(originWall);
    const target = (dayOf(startWall) + days) * DAY_MS + timeOfDay(edited.start.date);
    const shift = target - edited.start.date.getTime();
    const place = (value: IcsDateObject): IcsDateObject => {
      const date = new Date(value.date.getTime() + shift);
      return { ...value, date, local: value.local && { ...value.local, date } };
    };
    const newStart = place(edited.start);
    const newEnd = edited.end && place(edited.end);
    if (newEnd) checkDuration(newStart, newEnd);
    return withStart(newStart, { end: newEnd, duration: undefined }, days);
  }

  const newTime = {
    ...edited.start,
    date: new Date(originDay * DAY_MS + timeOfDay(edited.start.date)),
  };
  const shift =
    inSeries(instantsOf(newTime, timezone)[0], newTime).getTime() - originWall.getTime();
  const newStart = movesStart ? moveBy(start, shift) : start;
  const days = dayOf(wallOf(newStart)) - dayOf(startWall);

  const keepsDuration = editedDuration === undefined || editedDuration === shownDuration;
  if (keepsDuration && !end) return withStart(newStart, { end, duration }, days);
  const newDuration = keepsDuration ? readInstant(end!) - readInstant(start) : editedDuration;
  const newEnd = atInstant(keepsDuration ? end! : newStart, readInstant(newStart) + newDuration);
  checkDuration(newStart, newEnd, newDuration);
  return withStart(newStart, { end: newEnd, duration: keepsDuration ? duration : undefined }, days);
};
