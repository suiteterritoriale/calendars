/** A day on a calendar, independent of the display time zone. */
export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A clock reading. Two instants can have the same reading when clocks go back. */
export interface LocalDateTime {
  readonly date: CalendarDate;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export interface Instant {
  readonly epochMilliseconds: number;
}

export interface ZonedStart {
  readonly instant: Instant;
  readonly timeZone: string;
  readonly local: LocalDateTime;
}
