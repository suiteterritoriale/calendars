import type { IcsDateObject, IcsEvent, IcsRecurrenceRule } from "ts-ics";

import { wallClock } from "./series";
import { fromWallClock, toWallClock } from "./timezone";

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

export const sameTimes = (a: FormTimes, b: FormTimes): boolean =>
  a.start.type === b.start.type &&
  a.start.date.getTime() === b.start.date.getTime() &&
  a.end?.date.getTime() === b.end?.date.getTime();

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

/**
 * Apply to a series the time change from `shown` to `edited`, in
 * `timezone`. The form can show any occurrence, so the series takes the
 * change of the time of day and of the duration, not the date. It keeps its
 * own timezone, so that its rule keeps its meaning.
 *
 * `recurrenceId` is the original date of an occurrence that has its own
 * times. A new start then applies from this date, not from the time shown.
 */
export const withTimeEdit = (
  master: IcsEvent,
  shown: FormTimes,
  edited: IcsEvent,
  timezone: string,
  recurrenceId?: IcsDateObject,
): IcsEvent => {
  const { start, end, duration } = master;
  if (sameTimes(shown, edited)) return { ...edited, start, end, duration } as IcsEvent;
  // An all-day occurrence of a timed series gives no time for the series.
  if (shown.start.type === edited.start.type && shown.start.type !== start.type) {
    throw new Error("Cannot apply the times of this occurrence to the series");
  }

  // The offset between the two timezones can change during the day of the
  // occurrence. Thus, compare the times in the timezone of the series.
  const inSeries = ({ type, date }: IcsDateObject): Date =>
    type === "DATE"
      ? date
      : toWallClock(fromWallClock(date, timezone), start.local?.timezone ?? "UTC");
  const durationOf = (times: FormTimes): number | undefined =>
    times.end ? inSeries(times.end).getTime() - inSeries(times.start).getTime() : undefined;

  const startWall = wallOf(start);
  const movesStart =
    shown.start.type !== edited.start.type ||
    shown.start.date.getTime() !== edited.start.date.getTime();
  const origin: IcsDateObject =
    recurrenceId && movesStart
      ? { type: recurrenceId.type, date: wallClock(recurrenceId, timezone) }
      : shown.start;
  const originWall = inSeries(origin);
  const originDay = dayOf(origin.date);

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
    return withStart(
      place(edited.start),
      { end: edited.end && place(edited.end), duration: undefined },
      days,
    );
  }

  const newTime = new Date(originDay * DAY_MS + timeOfDay(edited.start.date));
  const shift = inSeries({ ...edited.start, date: newTime }).getTime() - originWall.getTime();
  const newStart = moveBy(start, shift);
  const newDuration = durationOf(edited);
  const keepsDuration = newDuration === undefined || newDuration === durationOf(shown);
  return withStart(
    newStart,
    keepsDuration
      ? { end: end && moveBy(end, shift), duration }
      : { end: moveBy(newStart, newDuration), duration: undefined },
    dayOf(wallOf(newStart)) - dayOf(startWall),
  );
};
