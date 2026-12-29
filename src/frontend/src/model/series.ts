import { moveToDate } from "./time";

type Start = Temporal.ZonedDateTime;

/** The original start identifies a meeting even after the organizer moves it. */
export type OccurrenceException =
  | { readonly kind: "cancelled"; readonly original: Start }
  | { readonly kind: "moved"; readonly original: Start; readonly start: Start };

export interface EventSeries {
  readonly frequency: "WEEKLY" | "MONTHLY";
  readonly start: Start;
  readonly endExclusive?: Start;
  readonly exceptions: readonly OccurrenceException[];
}

type Occurrence = OccurrenceException | { readonly kind: "scheduled"; readonly original: Start };

/** Look up one scheduled start in the time zone of the series. */
export function findOccurrence(series: EventSeries, original: Start): Occurrence | undefined {
  const { start, endExclusive, frequency } = series;
  if (
    original.epochNanoseconds < start.epochNanoseconds ||
    (endExclusive && original.epochNanoseconds >= endExclusive.epochNanoseconds)
  ) {
    return;
  }

  const local = original.withTimeZone(start.timeZoneId);
  const onSchedule =
    frequency === "WEEKLY" ? local.dayOfWeek === start.dayOfWeek : local.day === start.day;
  if (!onSchedule || !moveToDate(start, local.toPlainDate())?.equals(local)) return;

  return (
    series.exceptions.find((item) => item.original.equals(local)) ?? {
      kind: "scheduled",
      original: local,
    }
  );
}

/** Replace the change for one meeting. A cancelled meeting cannot move. */
function changeOccurrence(
  series: EventSeries,
  change: OccurrenceException,
): EventSeries | undefined {
  const current = findOccurrence(series, change.original);
  if (!current || current.kind === "cancelled") return;

  const exceptions = series.exceptions.filter((item) => item !== current);
  // Moving back to the original time removes the exception.
  if (
    change.kind === "cancelled" ||
    change.start.epochNanoseconds !== current.original.epochNanoseconds
  ) {
    exceptions.push({ ...change, original: current.original });
  }
  return { ...series, exceptions };
}

export function moveOccurrence(
  series: EventSeries,
  original: Start,
  start: Start,
): EventSeries | undefined {
  return changeOccurrence(series, { kind: "moved", original, start });
}

export function cancelOccurrence(series: EventSeries, original: Start): EventSeries | undefined {
  return changeOccurrence(series, { kind: "cancelled", original });
}

export type MoveThisAndFutureResult =
  | { readonly kind: "unmatched" }
  | {
      readonly kind: "split";
      /** No earlier meetings remain when the first meeting moves. */
      readonly before: EventSeries | undefined;
      readonly after: EventSeries;
    };

/** Plan a change of day for a simple monthly rule before saving either part. */
export function moveThisAndFuture(
  series: EventSeries,
  selected: Start,
  newDay: number,
): MoveThisAndFutureResult {
  const { start } = series;
  // A change to the 31st can leave a cancellation without a meeting in June.
  if (
    series.frequency !== "MONTHLY" ||
    series.endExclusive ||
    start.day > 28 ||
    !Number.isInteger(newDay) ||
    newDay < 1 ||
    newDay > 28
  ) {
    return { kind: "unmatched" };
  }

  const meeting = findOccurrence(series, selected);
  if (meeting?.kind !== "scheduled") return { kind: "unmatched" };

  const move = (value: Start) => moveToDate(value, value.toPlainDate().with({ day: newDay }));
  const newStart = move(meeting.original);
  if (!newStart) return { kind: "unmatched" };

  const earlier: OccurrenceException[] = [];
  const later: OccurrenceException[] = [];
  for (const change of series.exceptions) {
    if (change.original.epochNanoseconds < selected.epochNanoseconds) {
      earlier.push(change);
      continue;
    }
    const original = move(change.original);
    if (!original) return { kind: "unmatched" };
    // A moved meeting keeps its own time. Only its position in the series changes.
    later.push({ ...change, original });
  }

  return {
    kind: "split",
    before: meeting.original.equals(start)
      ? undefined
      : { ...series, endExclusive: meeting.original, exceptions: earlier },
    after: { frequency: "MONTHLY", start: newStart, exceptions: later },
  };
}
