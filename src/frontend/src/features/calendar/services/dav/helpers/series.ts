import {
  getEventEnd,
  type IcsAttendee,
  type IcsDateObject,
  type IcsEvent,
  type IcsRecurrenceRule,
} from "ts-ics";

import { isKnownTimezone, isRepeatedTime, toOccurrenceInstant, toWallClock } from "./timezone";

const emailsOf = (attendees: IcsAttendee[] | undefined): Set<string> =>
  new Set(attendees?.map((a) => a.email.toLowerCase()));

/**
 * Give each attendee that `source` lists the PARTSTAT that `source` has.
 * The other attendees keep their PARTSTAT.
 */
export const withPartstatsFrom = (
  attendees: IcsAttendee[] | undefined,
  source: IcsEvent,
): IcsAttendee[] | undefined =>
  attendees?.map((a) => {
    const email = a.email.toLowerCase();
    const known = source.attendees?.find((s) => s.email.toLowerCase() === email);
    return known ? { ...a, partstat: known.partstat } : a;
  });

/**
 * Apply to an override the attendee change from `oldMaster` to
 * `newMaster`. Remove the attendees that the new master removes. Add the
 * attendees that the new master adds, except to a cancelled override.
 */
const withSeriesAttendeeChange = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): IcsEvent => {
  const before = emailsOf(oldMaster.attendees);
  const after = emailsOf(newMaster.attendees);
  const present = emailsOf(override.attendees);

  const kept = (override.attendees ?? []).filter((a) => {
    const email = a.email.toLowerCase();
    return !before.has(email) || after.has(email);
  });
  const added =
    override.status === "CANCELLED"
      ? []
      : (newMaster.attendees ?? []).filter((a) => {
          const email = a.email.toLowerCase();
          return !before.has(email) && !present.has(email);
        });

  const attendees = [...kept, ...added];
  return { ...override, attendees: attendees.length > 0 ? attendees : undefined };
};

const DETAILS = ["summary", "location", "description", "url", "class", "timeTransparent"] as const;

type Detail = (typeof DETAILS)[number];

/** The value that a missing detail has in RFC 5545. */
const DEFAULTS: Partial<Record<Detail, string>> = { class: "PUBLIC", timeTransparent: "OPAQUE" };

const detailOf = (event: IcsEvent, key: Detail) => event[key] ?? DEFAULTS[key];

/**
 * Give the edited details of `newMaster` for each detail that `override`
 * inherits from `oldMaster`. The override keeps its own details.
 */
const inheritedDetails = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): Partial<Pick<IcsEvent, Detail>> =>
  Object.fromEntries(
    DETAILS.filter((key) => detailOf(override, key) === detailOf(oldMaster, key)).map((key) => [
      key,
      newMaster[key],
    ]),
  );

/**
 * Apply to an override the change from `oldMaster` to `newMaster`: the
 * attendee change, and the details that the override inherits.
 */
export const withSeriesChange = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): IcsEvent => ({
  ...withSeriesAttendeeChange(override, oldMaster, newMaster),
  ...inheritedDetails(override, oldMaster, newMaster),
});

/**
 * Find the stored override of the occurrence that `event` shows. Give
 * undefined when the offset does not fit the timezone, or when more than one
 * override has this date.
 */
export const findOverride = (events: IcsEvent[], event: IcsEvent): IcsEvent | undefined => {
  const value = event.recurrenceId?.value;
  if (!value) return undefined;
  const instant = toOccurrenceInstant(value);
  const { local } = value;
  if (local && toWallClock(instant, local.timezone).getTime() !== local.date.getTime()) {
    return undefined;
  }
  const matches = events.filter(
    (e) => e.uid === event.uid && e.recurrenceId?.value.date.getTime() === instant.getTime(),
  );
  return matches.length === 1 ? matches[0] : undefined;
};

/** The VEVENTs of a new series: the master and its overrides. */
export interface SplitSeries {
  master: IcsEvent;
  overrides: IcsEvent[];
}

/**
 * Give the wall-clock time of a date in the timezone ("fake UTC"). A
 * date, or no timezone, keeps the value.
 */
export const wallClock = (value: IcsDateObject, timezone: string | undefined): Date => {
  if (!timezone || value.type === "DATE") return value.date;
  if (value.local?.timezone === timezone) return value.local.date;
  return toWallClock(value.date, timezone);
};

/**
 * Give the timezone to compare the dates of a series in. It is undefined
 * for a UTC or all-day series, and for a timezone that Intl does not know.
 * Then the dates compare as instants.
 */
export const zoneOf = (master: IcsEvent): string | undefined => {
  const timezone = master.start.local?.timezone;
  return timezone && isKnownTimezone(timezone) ? timezone : undefined;
};

/** Give the instant of an occurrence as `wallClock` gives the dates of its series. */
export const cutoffOf = (master: IcsEvent, instant: Date): Date => {
  const zone = zoneOf(master);
  return zone ? toWallClock(instant, zone) : instant;
};

/** Tell if a date of the series, such as a RECURRENCE-ID, is the occurrence at `instant`. */
export const isOccurrenceAt = (master: IcsEvent, value: IcsDateObject, instant: Date): boolean =>
  wallClock(value, zoneOf(master)).getTime() === cutoffOf(master, instant).getTime();

/**
 * Give the date of the occurrence at `instant` in the format of the series,
 * for a RECURRENCE-ID or an EXDATE. In a timezone that Intl does not know,
 * the date is in UTC.
 */
export const occurrenceDateOf = (master: IcsEvent, instant: Date): IcsDateObject => {
  const date = cutoffOf(master, instant);
  const { type, local } = master.start;
  return { type, date, local: local && zoneOf(master) ? { ...local, date } : undefined };
};

/**
 * Give the duration of an event. A DTEND gives a wall-clock duration, so
 * a date over a DST change compares well. No DTEND and no DURATION gives
 * undefined.
 */
const durationOf = (event: IcsEvent, zone: string | undefined): number | undefined => {
  if (event.end) {
    return wallClock(event.end, zone).getTime() - wallClock(event.start, zone).getTime();
  }
  if (!event.duration) return undefined;
  return getEventEnd(event).getTime() - event.start.date.getTime();
};

/**
 * Give the parts of a rule that place its dates, in a stable order. The
 * bounds (COUNT and UNTIL) and the default interval are left out.
 */
const patternOf = (rule: IcsRecurrenceRule): [string, unknown][] => {
  const { count: _count, until: _until, ...parts } = rule;
  return Object.entries({ ...parts, interval: parts.interval ?? 1 })
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .sort(([a], [b]) => a.localeCompare(b));
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Give the number of calendar days from `from` to `to`, two wall-clock times. */
const daysBetween = (from: Date, to: Date): number =>
  Math.floor(to.getTime() / DAY_MS) - Math.floor(from.getTime() / DAY_MS);

/**
 * Tell if a fixed offset from `from` to `to` maps each date of the old
 * rule to the date at the same position in the new rule. The rules must
 * match. Then any rule keeps its positions when the edit keeps the day.
 * A daily or weekly rule keeps them when the edit moves whole weeks, as
 * the weekdays stay the same. With no BY parts, the day comes from the
 * start, so any move keeps them.
 */
const offsetKeepsPositions = (
  oldRule: IcsRecurrenceRule | undefined,
  newRule: IcsRecurrenceRule | undefined,
  from: Date,
  to: Date,
): boolean => {
  if (!oldRule || !newRule) return false;
  const pattern = patternOf(oldRule);
  if (JSON.stringify(pattern) !== JSON.stringify(patternOf(newRule))) return false;
  const days = daysBetween(from, to);
  if (days === 0) return true;
  if (oldRule.frequency !== "DAILY" && oldRule.frequency !== "WEEKLY") return false;
  const byParts = pattern
    .map(([key]) => key)
    .filter((key) => !["frequency", "interval", "workweekStart"].includes(key));
  if (byParts.length === 0) return true;
  return days % 7 === 0 && byParts.every((key) => key === "byDay");
};

/** Give a date at the wall-clock time, in the format of the start of the master. */
const atWallClock = (master: IcsEvent, wall: Date): IcsDateObject => ({
  date: wall,
  type: master.start.type,
  local: master.start.local && { ...master.start.local, date: wall },
});

/** Give an event with its start and end in UTC. */
const inUtc = (event: IcsEvent): IcsEvent => {
  const toUtc = (value: IcsDateObject): IcsDateObject => ({
    type: value.type,
    date: toOccurrenceInstant(value),
  });
  return {
    ...event,
    start: toUtc(event.start),
    ...(event.end && { end: toUtc(event.end) }),
  } as IcsEvent;
};

/** Tell if the start or the end of an event occurs twice in its timezone. */
const isInRepeatedHour = ({ start, end }: IcsEvent): boolean =>
  isRepeatedTime(start) || (!!end && isRepeatedTime(end));

/**
 * Prepare an event with no RRULE for its ICS. In the hour that occurs
 * twice, its dates are in UTC, as a TZID date would lose the instant.
 */
export const withRealInstants = (event: IcsEvent): IcsEvent =>
  !event.recurrenceRule && isInRepeatedHour(event) ? inUtc(event) : event;

/**
 * Build the new series of a "this and future" edit.
 *
 * `newMaster` is the edited occurrence, with the UID and the RRULE of the
 * new series. `cutoff` is the original time of the edited occurrence, as
 * wall-clock time in the timezone of the edit. `cutoffInstant` is the same
 * time as a real instant.
 *
 * The new series has the timezone of the edit. But a UTC series stays in
 * UTC when the edit starts or ends in the hour that occurs twice at the
 * end of daylight saving time. A TZID date would lose the instant. This
 * applies only when the exceptions keep their positions in UTC.
 *
 * The attendees keep the PARTSTAT of the old master, not the answer for
 * one date. The overrides and EXDATEs after the cutoff move to the new
 * series. Their RECURRENCE-ID moves with the new start. They are dropped
 * when this move does not give the matching date of the new rule (see
 * offsetKeepsPositions), or gives a date after its UNTIL. An override
 * that does not move its date moves with the new start too. The
 * overrides get the attendee change and the organizer of the edit. They
 * get the edited title, location, description, video link, visibility
 * and availability where they inherit the old ones. An answer for the
 * edited occurrence stays on the first date of the new series.
 */
export const splitSeries = (
  source: IcsEvent[],
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
  cutoff: Date,
  cutoffInstant: Date,
): SplitSeries => {
  const zone = zoneOf(oldMaster);
  const allDay = oldMaster.start.type === "DATE";
  if (!zone && !allDay && isInRepeatedHour(newMaster)) {
    const utcMaster = inUtc(newMaster);
    // The edit can move the UTC day but not the local day. Then the rule
    // does not match in UTC.
    const { recurrenceRule: rule } = oldMaster;
    if (offsetKeepsPositions(rule, utcMaster.recurrenceRule, cutoffInstant, utcMaster.start.date)) {
      return splitSeries(source, oldMaster, utcMaster, cutoffInstant, cutoffInstant);
    }
  }
  const cutoffInZone = allDay ? cutoff : cutoffOf(oldMaster, cutoffInstant);
  const newStart = newMaster.start.local?.date ?? newMaster.start.date;
  const fromCutoff = (value: IcsDateObject): number =>
    wallClock(value, zone).getTime() - cutoffInZone.getTime();
  const keepsPositions = offsetKeepsPositions(
    oldMaster.recurrenceRule,
    newMaster.recurrenceRule,
    cutoff,
    newStart,
  );
  const shift = (value: IcsDateObject): IcsDateObject =>
    atWallClock(newMaster, new Date(newStart.getTime() + fromCutoff(value)));
  const until = newMaster.recurrenceRule?.until;
  const untilWall = until && wallClock(until, newMaster.start.local?.timezone);
  const untilEnd = untilWall && untilWall.getTime() + (until.type === "DATE" ? DAY_MS : 1);
  /** Tell if a date after the cutoff moves to a date of the new series. */
  const movesToNewSeries = (value: IcsDateObject): boolean =>
    keepsPositions &&
    fromCutoff(value) > 0 &&
    (untilEnd === undefined || shift(value).date.getTime() < untilEnd);

  const exceptionDates = oldMaster.exceptionDates?.filter(movesToNewSeries).map(shift);
  const master: IcsEvent = {
    ...newMaster,
    attendees: withPartstatsFrom(newMaster.attendees, oldMaster),
    exceptionDates: exceptionDates?.length ? exceptionDates : undefined,
  };

  const overrides = source.filter((e) => e.uid === oldMaster.uid && e.recurrenceId);
  const moveOverride = (override: IcsEvent): IcsEvent => {
    const recurrenceId = override.recurrenceId!;
    const carried = {
      ...withSeriesChange(override, oldMaster, master),
      // SabreDAV refuses a series whose components have other organizers.
      organizer: master.organizer ?? override.organizer,
      uid: master.uid,
      recurrenceId: { ...recurrenceId, value: shift(recurrenceId.value) },
    };
    const ownTime = fromCutoff(override.start) !== fromCutoff(recurrenceId.value);
    if (ownTime) return carried;
    const start = shift(override.start);
    // An override with the duration of the old master takes the new one.
    if (durationOf(override, zone) !== durationOf(oldMaster, zone)) {
      return { ...carried, start, ...(override.end && { end: shift(override.end) }) } as IcsEvent;
    }
    if (newMaster.duration) {
      return { ...carried, start, end: undefined, duration: newMaster.duration } as IcsEvent;
    }
    const newDuration = durationOf(newMaster, newMaster.start.local?.timezone);
    if (newDuration === undefined) return { ...carried, start } as IcsEvent;
    const end = atWallClock(newMaster, new Date(start.date.getTime() + newDuration));
    return { ...carried, start, end, duration: undefined } as IcsEvent;
  };
  const moved = overrides.filter((e) => movesToNewSeries(e.recurrenceId!.value)).map(moveOverride);

  const edited = overrides.find((e) => fromCutoff(e.recurrenceId!.value) === 0);
  const answers = edited && withPartstatsFrom(master.attendees, edited);
  const answered = answers?.some((a, i) => a.partstat !== master.attendees?.[i].partstat);
  if (!answered) return { master, overrides: moved };

  const first: IcsEvent = {
    ...master,
    recurrenceRule: undefined,
    exceptionDates: undefined,
    recurrenceId: { value: atWallClock(master, newStart) },
    attendees: answers,
  };
  return { master, overrides: [first, ...moved] };
};
