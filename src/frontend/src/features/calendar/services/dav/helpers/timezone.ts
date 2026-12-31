import type { IcsDateObject } from "ts-ics";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The date and time of an instant in an IANA timezone. */
export type DateComponents = {
  year: number;
  month: number; // 1-12 (not 0-11 like JS Date)
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
};

const FORMATTER_CACHE_MAX_SIZE = 50;

const utcDateComponents = (date: Date): DateComponents => ({
  year: date.getUTCFullYear(),
  month: date.getUTCMonth() + 1,
  day: date.getUTCDate(),
  hours: date.getUTCHours(),
  minutes: date.getUTCMinutes(),
  seconds: date.getUTCSeconds(),
});

/**
 * Converts UTC instants to date components in IANA timezones.
 *
 * Each instance keeps a cache of Intl formatters, and the timezones that
 * Intl rejected. For a rejected timezone, the converter gives UTC
 * components at once. It does not call Intl again, and it logs no new
 * warning.
 */
export class TimezoneConverter {
  private readonly formatters = new Map<string, Intl.DateTimeFormat>();
  private readonly failed = new Set<string>();

  /** Tell if Intl rejected the timezone. */
  hasFailed(timezone: string): boolean {
    return this.failed.has(timezone);
  }

  /**
   * Extract date/time components from a UTC instant in a specific timezone.
   *
   * Uses Intl.DateTimeFormat to correctly handle DST transitions and
   * non-standard offsets (e.g., UTC+5:30 for India, UTC+5:45 for Nepal).
   *
   * If Intl rejects the timezone, returns the UTC components of the date
   * and logs a warning.
   */
  getDateComponents(date: Date, timezone: string): DateComponents {
    if (this.failed.has(timezone)) {
      return utcDateComponents(date);
    }
    let formatter = this.formatters.get(timezone);
    if (!formatter) {
      if (this.formatters.size >= FORMATTER_CACHE_MAX_SIZE) {
        const firstKey = this.formatters.keys().next().value;
        this.formatters.delete(firstKey as string);
      }
      try {
        formatter = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        });
      } catch (error) {
        // Intl throws a RangeError for a timezone that it does not know.
        // Without this fallback, the conversion throws. UTC components can
        // be wrong by the timezone offset.
        this.failed.add(timezone);
        console.warn(
          `[TimezoneConverter] getDateComponents failed for timezone "${timezone}"; falling back to UTC components:`,
          error,
        );
        return utcDateComponents(date);
      }
      this.formatters.set(timezone, formatter);
    }
    // Only the constructor checks the timezone. Thus, an invalid date
    // throws here and does not mark the timezone as failed.
    const parts = formatter.formatToParts(date);

    const get = (type: Intl.DateTimeFormatPartTypes): number => {
      const part = parts.find((p) => p.type === type);
      return part ? parseInt(part.value, 10) : 0;
    };

    return {
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hours: get("hour") === 24 ? 0 : get("hour"), // Intl may return 24 for midnight
      minutes: get("minute"),
      seconds: get("second"),
    };
  }
}

const shared = new TimezoneConverter();

/** Tell if Intl knows the timezone. */
export const isKnownTimezone = (timezone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
};

/** Give one ID for all the names of a timezone. An unknown name does not change. */
export const canonicalTimezone = (timezone: string): string =>
  isKnownTimezone(timezone)
    ? new Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions().timeZone
    : timezone;

/**
 * Give the wall-clock time of `date` in `timezone`. The result stores
 * that time in UTC fields ("fake UTC"), so 10:00 in Paris becomes 10:00Z.
 *
 * The result has no milliseconds. For a timezone that Intl does not
 * know, the result is the UTC time of `date`.
 */
export const toWallClock = (date: Date, timezone: string): Date => {
  const c = shared.getDateComponents(date, timezone);
  return new Date(Date.UTC(c.year, c.month - 1, c.day, c.hours, c.minutes, c.seconds));
};

/**
 * Give the instant that has the wall-clock time `wall` ("fake UTC") in
 * `timezone`. In a DST gap, the result is the instant after the gap.
 */
export const fromWallClock = (wall: Date, timezone: string): Date => {
  // toWallClock drops milliseconds. Thus, the search uses whole seconds
  // and adds the milliseconds back at the end.
  const ms = wall.getUTCMilliseconds();
  const target = wall.getTime() - ms;
  const offsetAt = (utc: number) => toWallClock(new Date(utc), timezone).getTime() - utc;
  const first = target - offsetAt(target);
  // The offset at the first guess can differ near a DST change. A second
  // guess uses the offset at the first one.
  const second = target - offsetAt(first);
  if (toWallClock(new Date(second), timezone).getTime() === target) {
    return new Date(second + ms);
  }
  // In a DST gap, no instant has this wall-clock time. The two guesses
  // fall on each side of the gap.
  return new Date(Math.max(first, second) + ms);
};

/** Give the milliseconds of a UTC offset such as "+0200". */
const offsetMs = (tzoffset: string): number => {
  const m = /^([+-])(\d{2})(\d{2})$/.exec(tzoffset);
  if (!m) return 0;
  const ms = (Number(m[2]) * 60 + Number(m[3])) * 60_000;
  return m[1] === "-" ? -ms : ms;
};

/**
 * Give the instant of an occurrence date from the grid.
 *
 * The grid gives the wall-clock time and the UTC offset of the
 * occurrence. The offset tells apart the two times of the hour that
 * repeats when daylight saving time ends. An all-day date stays at
 * midnight UTC, as in the server expansion.
 */
export const toOccurrenceInstant = (value: IcsDateObject): Date => {
  if (value.type === "DATE" || !value.local) return new Date(value.date);
  return new Date(new Date(value.local.date).getTime() - offsetMs(value.local.tzoffset));
};

/**
 * Tell if the wall-clock time of `value` occurs twice in its timezone, as
 * in the hour that repeats when daylight saving time ends. A TZID date
 * cannot tell which of the two instants it is.
 */
export const isRepeatedTime = (value: IcsDateObject): boolean => {
  if (value.type === "DATE" || !value.local) return false;
  const { timezone } = value.local;
  const wall = new Date(value.local.date).getTime();
  const instant = toOccurrenceInstant(value).getTime();
  // The offsets before and after a DST change give the two instants.
  return [-DAY_MS, DAY_MS].some((delta) => {
    const near = instant + delta;
    const other = wall - (toWallClock(new Date(near), timezone).getTime() - near);
    return other !== instant && toWallClock(new Date(other), timezone).getTime() === wall;
  });
};
