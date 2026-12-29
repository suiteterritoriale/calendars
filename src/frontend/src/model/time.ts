/** A change to the title must leave the stored times and duration intact. */
export type TimeEdit = "keep" | "change";

/**
 * Keep the local time when moving a meeting to another date.
 * An unchanged date keeps its exact instant, including the second
 * occurrence of a repeated hour. A new date must have a unique match.
 */
export function moveToDate(start: Temporal.ZonedDateTime, date: Temporal.PlainDate) {
  if (date.equals(start.toPlainDate())) return start;
  const local = date.toPlainDateTime(start.toPlainTime());
  try {
    return local.toZonedDateTime(start.timeZoneId, { disambiguation: "reject" });
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}
