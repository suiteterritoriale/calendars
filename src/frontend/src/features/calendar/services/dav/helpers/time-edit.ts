import type { IcsDateObject, IcsEvent, IcsRecurrenceRule } from "ts-ics";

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
const durationOf = ({ start, end }: FormTimes): number | undefined =>
  end ? end.date.getTime() - start.date.getTime() : undefined;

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

/**
 * Move the weekdays of a rule with its start. Throw for a rule that has no
 * equivalent on the new day, such as the last Sunday of the month.
 */
const moveRule = (
  rule: IcsRecurrenceRule | undefined,
  days: number,
): IcsRecurrenceRule | undefined => {
  if (!rule || days === 0) return rule;
  const { frequency, interval, count: _count, until: _until, workweekStart: _wkst, ...by } = rule;
  const parts = Object.entries(by).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v != null));
  if (parts.length === 0) return rule;

  const { byDay } = rule;
  // With an interval of weeks, a day that changes week changes its dates.
  const keepsWeeks = (interval ?? 1) === 1 || byDay?.length === 1;
  if (parts.length > 1 || !byDay || frequency !== "WEEKLY" || !keepsWeeks) {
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
 * Apply to a series the time change from `shown` to `edited`, in
 * `timezone`. The form can show any occurrence, so the series takes the
 * change of the time of day and of the duration, not the date. It keeps its
 * own timezone, so that its rule keeps its meaning.
 */
export const withTimeEdit = (
  master: IcsEvent,
  shown: FormTimes,
  edited: IcsEvent,
  timezone: string,
): IcsEvent => {
  const { start, end, duration } = master;
  const rule = edited.recurrenceRule;
  if (sameTimes(shown, edited)) return { ...edited, start, end, duration } as IcsEvent;

  const newDuration = durationOf(edited);
  const startWall = start.local?.date ?? start.date;

  if (start.type !== edited.start.type) {
    const allDay = edited.start.type === "DATE";
    const firstDay = allDay ? toWallClock(start.date, timezone) : start.date;
    const target = dayOf(firstDay) * DAY_MS + (allDay ? 0 : timeOfDay(edited.start.date));
    const shift = target - edited.start.date.getTime();
    const place = (value: IcsDateObject): IcsDateObject => {
      const date = new Date(value.date.getTime() + shift);
      return { ...value, date, local: value.local && { ...value.local, date } };
    };
    return {
      ...edited,
      start: place(edited.start),
      end: edited.end && place(edited.end),
      duration: undefined,
      recurrenceRule: moveRule(rule, dayOf(firstDay) - dayOf(startWall)),
    } as IcsEvent;
  }

  const shift = timeOfDay(edited.start.date) - timeOfDay(shown.start.date);
  const newStart = moveBy(start, shift);
  const newWall = newStart.local?.date ?? newStart.date;
  const keepsDuration = newDuration === undefined || newDuration === durationOf(shown);
  return {
    ...edited,
    start: newStart,
    ...(keepsDuration
      ? { end: end && moveBy(end, shift), duration }
      : { end: moveBy(newStart, newDuration), duration: undefined }),
    recurrenceRule: moveRule(rule, dayOf(newWall) - dayOf(startWall)),
  } as IcsEvent;
};
