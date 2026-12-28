import { expectTypeOf } from "vitest";
import { moveThisAndFuture } from "../../../model/monthlySeries";
import { inTimeZone } from "../helpers/timezone";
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

const atNine = (month: number, day: number) => ({
  date: { year: 2026, month, day },
  hour: 9,
  minute: 0,
  second: 0,
});

describe("This and future occurrences (#216)", () => {
  it("keeps February cancelled on the old schedule and June cancelled on the new one", () => {
    const series = readMonthlySeries(parseIcs(calendar).events!)!;
    const plan = moveThisAndFuture(series, atNine(4, 17), 18);

    expect(plan).toEqual({
      kind: "split",
      before: {
        timeZone: "Europe/Paris",
        start: atNine(1, 17),
        endExclusive: atNine(4, 17),
        cancelled: [atNine(2, 17)],
      },
      after: {
        timeZone: "Europe/Paris",
        start: atNine(4, 18),
        cancelled: [atNine(6, 18)],
      },
    });
    expect(series.cancelled).toEqual([atNine(2, 17), atNine(6, 17)]);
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
    expect(plan).toMatchObject({
      kind: "split",
      before: undefined,
      after: { start: atNine(1, 18) },
    });
  });

  it("leaves bounded rules outside this operation", () => {
    const events = parseIcs(calendar.replace("MONTHLY", "MONTHLY;COUNT=8")).events!;
    expect(readMonthlySeries(events)).toBeUndefined();
  });
});

it("keeps the two instants for 02:30 in Paris distinct", () => {
  const first = inTimeZone(
    { epochMilliseconds: Date.parse("2026-10-25T00:30:00Z") },
    "Europe/Paris",
  );
  const second = inTimeZone(
    { epochMilliseconds: Date.parse("2026-10-25T01:30:00Z") },
    "Europe/Paris",
  );
  expect(first.local).toEqual(second.local);
  expect(first.instant).not.toEqual(second.instant);
  expectTypeOf(first.local).not.toExtend<typeof first.instant>();
});
