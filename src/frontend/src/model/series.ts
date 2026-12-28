import type { Temporal } from "@js-temporal/polyfill";
import { moveToDate } from "./time";

/** One meeting each month at the same local time, with no end date. */
export interface MonthlySeries {
  readonly start: Temporal.ZonedDateTime;
  readonly cancelled: readonly Temporal.ZonedDateTime[];
}

interface EarlierMeetings {
  readonly start: Temporal.ZonedDateTime;
  readonly endExclusive: Temporal.ZonedDateTime;
  readonly cancelled: readonly Temporal.ZonedDateTime[];
}

export type MoveThisAndFutureResult =
  | { readonly kind: "unmatched" }
  | {
      readonly kind: "split";
      /** No earlier meetings remain when the first meeting moves. */
      readonly before: EarlierMeetings | undefined;
      readonly after: MonthlySeries;
    };

/** Identify a meeting by its scheduled start in the time zone of the series. */
function matches(start: Temporal.ZonedDateTime, value: Temporal.ZonedDateTime) {
  return (
    value.epochNanoseconds >= start.epochNanoseconds &&
    value.day === start.day &&
    moveToDate(start, value.toPlainDate())?.equals(value)
  );
}

/** Plan both parts of a monthly series before saving either part. */
export function moveThisAndFuture(
  series: MonthlySeries,
  selected: Temporal.ZonedDateTime,
  newDay: number,
): MoveThisAndFutureResult {
  const { start, cancelled } = series;
  // Only days 1 to 28 exist in every month. A change to the 31st can
  // leave a cancellation without a meeting in the new schedule.
  if (!Number.isInteger(newDay) || newDay < 1 || newDay > 28 || start.day > 28) {
    return { kind: "unmatched" };
  }
  if (!matches(start, selected)) return { kind: "unmatched" };

  const move = (value: Temporal.ZonedDateTime) =>
    moveToDate(value, value.toPlainDate().with({ day: newDay }));
  const newStart = move(selected);
  if (!newStart) return { kind: "unmatched" };

  const earlier: Temporal.ZonedDateTime[] = [];
  const later: Temporal.ZonedDateTime[] = [];
  for (const date of cancelled) {
    if (!matches(start, date) || date.toPlainDate().equals(selected.toPlainDate())) {
      return { kind: "unmatched" };
    }
    if (date.epochNanoseconds < selected.epochNanoseconds) {
      earlier.push(date);
      continue;
    }
    const moved = move(date);
    if (!moved) return { kind: "unmatched" };
    later.push(moved);
  }

  return {
    kind: "split",
    before: selected.equals(start)
      ? undefined
      : { start, endExclusive: selected, cancelled: earlier },
    after: { start: newStart, cancelled: later },
  };
}
