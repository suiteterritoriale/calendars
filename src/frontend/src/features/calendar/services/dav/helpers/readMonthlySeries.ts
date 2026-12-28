import type { IcsEvent } from "ts-ics";
import type { MonthlySeries } from "../../../model/monthlySeries";
import { inTimeZone, isKnownTimezone } from "./timezone";

/** Read the schedule of a single monthly event with EXDATEs and no overrides. */
export function readMonthlySeries(events: readonly IcsEvent[]): MonthlySeries | undefined {
  const [event] = events;
  if (events.length !== 1 || event.recurrenceId || event.start.type !== "DATE-TIME") return;
  const rule = event.recurrenceRule;
  if (rule?.frequency !== "MONTHLY" || Object.keys(rule).length !== 1) return;
  const timeZone = event.start.local?.timezone;
  if (!timeZone || !isKnownTimezone(timeZone)) return;
  const cancelled = event.exceptionDates ?? [];
  if (cancelled.some((date) => date.type !== "DATE-TIME" || date.local?.timezone !== timeZone))
    return;

  const localStart = (date: Date) =>
    inTimeZone({ epochMilliseconds: date.getTime() }, timeZone).local;
  return {
    timeZone,
    start: localStart(event.start.date),
    cancelled: cancelled.map((value) => localStart(value.date)),
  };
}
