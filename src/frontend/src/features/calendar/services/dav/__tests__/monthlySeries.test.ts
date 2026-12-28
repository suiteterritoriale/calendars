import { Temporal } from "@js-temporal/polyfill";
import { moveThisAndFuture } from "@/model/series";
import { parseIcs } from "../helpers/ics";
import { readMonthlySeries } from "../helpers/readMonthlySeries";
import { splitSeries } from "../helpers/series";

const calendar = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//EN",
  "BEGIN:VEVENT",
  "UID:team",
  "DTSTAMP:20260101T000000Z",
  "DTSTART;TZID=Europe/Paris:20260117T090000",
  "DTEND;TZID=Europe/Paris:20260117T100000",
  "RRULE:FREQ=MONTHLY",
  "EXDATE;TZID=Europe/Paris:20260217T090000,20260617T090000",
  "SUMMARY:Team meeting",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const atNine = (month: number, day: number) =>
  Temporal.ZonedDateTime.from({ year: 2026, month, day, hour: 9, timeZone: "Europe/Paris" });

describe("This and future occurrences (#216)", () => {
  it("keeps February cancelled on the old schedule and June cancelled on the new one", () => {
    const series = readMonthlySeries(parseIcs(calendar).events!)!;
    const plan = moveThisAndFuture(series, atNine(4, 17), 18);

    if (plan.kind !== "split" || !plan.before) throw new Error("Expected two series");
    expect(plan.before.start.equals(atNine(1, 17))).toBe(true);
    expect(plan.before.endExclusive.equals(atNine(4, 17))).toBe(true);
    expect(plan.before.cancelled.map(String)).toEqual(["2026-02-17T09:00:00+01:00[Europe/Paris]"]);
    expect(plan.after.start.equals(atNine(4, 18))).toBe(true);
    expect(plan.after.cancelled.map(String)).toEqual(["2026-06-18T09:00:00+02:00[Europe/Paris]"]);
    expect(series.cancelled.map((date) => date.day)).toEqual([17, 17]);
  });

  it("shows why the existing operation loses the June cancellation", () => {
    const events = parseIcs(calendar).events!;
    const [master] = events;
    const [edited] = parseIcs(calendar.replaceAll("20260117", "20260418")).events!;
    const result = splitSeries(
      events,
      master,
      { ...edited, uid: "future", exceptionDates: undefined },
      new Date("2026-04-17T09:00:00Z"),
    );
    expect(result.master.exceptionDates).toBeUndefined();
  });

  it("stops if the new rule has no meeting in June", () => {
    const series = readMonthlySeries(parseIcs(calendar).events!)!;
    expect(moveThisAndFuture(series, atNine(4, 17), 31).kind).toBe("unmatched");
  });

  it("rejects a cancelled meeting as the first date of the new series", () => {
    const series = readMonthlySeries(parseIcs(calendar).events!)!;
    expect(moveThisAndFuture(series, atNine(2, 17), 18).kind).toBe("unmatched");
  });

  it("does not create an empty series when the first meeting moves", () => {
    const series = readMonthlySeries(parseIcs(calendar).events!)!;
    const plan = moveThisAndFuture(series, series.start, 18);
    if (plan.kind !== "split") throw new Error("Expected a new series");
    expect(plan.before).toBeUndefined();
    expect(plan.after.start.equals(atNine(1, 18))).toBe(true);
  });

  it("stops if the new time of a cancellation occurs twice", () => {
    const start = Temporal.ZonedDateTime.from("2026-09-17T02:30[Europe/Paris]");
    const cancelled = [start.add({ months: 1 })];
    expect(moveThisAndFuture({ start, cancelled }, start, 25).kind).toBe("unmatched");
  });

  it("leaves bounded rules outside this operation", () => {
    const events = parseIcs(calendar.replace("MONTHLY", "MONTHLY;COUNT=8")).events!;
    expect(readMonthlySeries(events)).toBeUndefined();
  });
});
