import type { IcsDateObject, IcsEvent } from "ts-ics";
import { Temporal } from "@/temporal";
import { findOccurrence, type EventSeries, type OccurrenceException } from "@/model/series";
import { isKnownTimezone } from "./timezone";

/** Read a schedule for one UID. Keep the original file for all other event data. */
export function readSeries(events: readonly IcsEvent[], uid: string): EventSeries | undefined {
  const instances = events.filter((event) => event.uid === uid);
  const masters = instances.filter((event) => !event.recurrenceId);
  if (masters.length !== 1) return;
  const [master] = masters;
  const rule = master.recurrenceRule;
  if (
    !rule ||
    (rule.frequency !== "MONTHLY" && rule.frequency !== "WEEKLY") ||
    Object.keys(rule).length !== 1 ||
    master.status === "CANCELLED"
  ) {
    return;
  }
  const zone = master.start.local?.timezone;
  if (!zone || !isKnownTimezone(zone)) return;

  const inSeriesZone = (value: IcsDateObject) => {
    if (value.type !== "DATE-TIME" || (value.local && !isKnownTimezone(value.local.timezone))) {
      return;
    }
    return Temporal.Instant.fromEpochMilliseconds(value.date.getTime()).toZonedDateTimeISO(zone);
  };
  const start = inSeriesZone(master.start);
  if (!start) return;
  const exceptions: OccurrenceException[] = [];
  const series: EventSeries = { frequency: rule.frequency, start, exceptions };
  for (const date of master.exceptionDates ?? []) {
    const original = inSeriesZone(date);
    if (!original || findOccurrence(series, original)?.kind !== "scheduled") return;
    exceptions.push({ kind: "cancelled", original });
  }
  for (const event of instances) {
    if (!event.recurrenceId) continue;
    if (event.recurrenceId.range || event.recurrenceRule) return;
    const original = inSeriesZone(event.recurrenceId.value);
    if (!original || findOccurrence(series, original)?.kind !== "scheduled") return;
    if (event.status === "CANCELLED") {
      exceptions.push({ kind: "cancelled", original });
      continue;
    }
    const moved = inSeriesZone(event.start);
    if (!moved) return;
    if (!moved.equals(original)) exceptions.push({ kind: "moved", original, start: moved });
  }
  return series;
}
