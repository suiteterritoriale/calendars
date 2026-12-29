import { Temporal } from "@/temporal";
import {
  cancelOccurrence,
  findOccurrence,
  moveOccurrence,
  moveThisAndFuture,
} from "@/model/series";
import { parseIcs } from "../helpers/ics";
import { readSeries } from "../helpers/readSeries";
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
    const series = readSeries(parseIcs(calendar).events!, "team")!;
    const plan = moveThisAndFuture(series, atNine(4, 17), 18);

    if (plan.kind !== "split" || !plan.before) throw new Error("Expected two series");
    expect(findOccurrence(plan.before, atNine(4, 17))).toBeUndefined();
    expect(findOccurrence(plan.before, atNine(2, 17))?.kind).toBe("cancelled");
    expect(findOccurrence(plan.after, atNine(6, 18))?.kind).toBe("cancelled");
    expect(plan.before.start.equals(atNine(1, 17))).toBe(true);
    expect(plan.before.endExclusive?.equals(atNine(4, 17))).toBe(true);
    expect(plan.before.exceptions.map((item) => String(item.original))).toEqual([
      "2026-02-17T09:00:00+01:00[Europe/Paris]",
    ]);
    expect(plan.after.start.equals(atNine(4, 18))).toBe(true);
    expect(plan.after.exceptions.map((item) => String(item.original))).toEqual([
      "2026-06-18T09:00:00+02:00[Europe/Paris]",
    ]);
    expect(series.exceptions.map((item) => item.original.day)).toEqual([17, 17]);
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
    const series = readSeries(parseIcs(calendar).events!, "team")!;
    expect(moveThisAndFuture(series, atNine(4, 17), 31).kind).toBe("unmatched");
  });

  it("rejects a cancelled meeting as the first date of the new series", () => {
    const series = readSeries(parseIcs(calendar).events!, "team")!;
    expect(moveThisAndFuture(series, atNine(2, 17), 18).kind).toBe("unmatched");
  });

  it("does not create an empty series when the first meeting moves", () => {
    const series = readSeries(parseIcs(calendar).events!, "team")!;
    const plan = moveThisAndFuture(series, series.start, 18);
    if (plan.kind !== "split") throw new Error("Expected a new series");
    expect(plan.before).toBeUndefined();
    expect(plan.after.start.equals(atNine(1, 18))).toBe(true);
  });

  it("stops if the new time of a cancellation occurs twice", () => {
    const start = Temporal.ZonedDateTime.from("2026-09-17T02:30[Europe/Paris]");
    const exceptions = [{ kind: "cancelled" as const, original: start.add({ months: 1 }) }];
    expect(moveThisAndFuture({ frequency: "MONTHLY", start, exceptions }, start, 25).kind).toBe(
      "unmatched",
    );
  });

  it("leaves bounded rules outside this operation", () => {
    const events = parseIcs(calendar.replace("MONTHLY", "MONTHLY;COUNT=8")).events!;
    expect(readSeries(events, "team")).toBeUndefined();
  });
});

describe("One meeting in a series", () => {
  const weekly = calendar
    .replace("FREQ=MONTHLY", "FREQ=WEEKLY")
    .replaceAll("20260117", "20261201")
    .replace(/^EXDATE.*\r\n/m, "");
  const moved = [
    "BEGIN:VEVENT",
    "UID:team",
    "DTSTAMP:20261001T000000Z",
    "RECURRENCE-ID:20261208T080000Z",
    "DTSTART;TZID=Europe/Paris:20261209T140000",
    "DTEND;TZID=Europe/Paris:20261209T150000",
    "SUMMARY:Moved",
    "END:VEVENT",
  ].join("\r\n");
  const file = weekly.replace("BEGIN:VEVENT", moved + "\r\nBEGIN:VEVENT");
  const tuesday = atNine(12, 8);
  const wednesday = atNine(12, 9).with({ hour: 14 });

  it("finds a moved meeting by its original start even when it precedes the master", () => {
    const events = parseIcs(file).events!;
    const series = readSeries(
      [...events, ...parseIcs(weekly.replace("UID:team", "UID:other")).events!],
      "team",
    )!;
    const meeting = findOccurrence(series, tuesday.withTimeZone("America/New_York"));
    if (meeting?.kind !== "moved") throw new Error("Expected the moved meeting");
    expect(meeting.start.equals(wednesday)).toBe(true);
    expect(findOccurrence(series, wednesday)).toBeUndefined();
  });

  it("replaces a move with one cancellation and leaves the next meeting alone", () => {
    const series = readSeries(parseIcs(weekly).events!, "team")!;
    const moved = moveOccurrence(series, tuesday, wednesday)!;
    const updated = moveOccurrence(moved, tuesday, wednesday.add({ hours: 1 }))!;
    expect(updated.exceptions).toHaveLength(1);
    const cancelled = cancelOccurrence(updated, tuesday)!;
    expect(cancelled.exceptions).toHaveLength(1);
    expect(findOccurrence(cancelled, tuesday)?.kind).toBe("cancelled");
    expect(findOccurrence(cancelled, tuesday.add({ weeks: 1 }))?.kind).toBe("scheduled");
    expect(moveOccurrence(cancelled, tuesday, wednesday)).toBeUndefined();
    expect(findOccurrence(series, tuesday)?.kind).toBe("scheduled");
  });

  it("removes the exception when a meeting returns to its original time", () => {
    const series = readSeries(parseIcs(file).events!, "team")!;
    expect(moveOccurrence(series, tuesday, tuesday)?.exceptions).toEqual([]);
  });

  it("keeps a moved meeting at its own time when the monthly schedule changes", () => {
    const series = readSeries(parseIcs(calendar).events!, "team")!;
    const moved = moveOccurrence(series, atNine(5, 17), atNine(5, 20))!;
    const plan = moveThisAndFuture(moved, atNine(4, 17), 18);
    if (plan.kind !== "split") throw new Error("Expected a split");
    const meeting = findOccurrence(plan.after, atNine(5, 18));
    if (meeting?.kind !== "moved") throw new Error("Expected the moved meeting");
    expect(meeting.start.equals(atNine(5, 20))).toBe(true);
  });

  it("reads a cancellation sent as an override", () => {
    const cancelled = file.replace("SUMMARY:Moved", "STATUS:CANCELLED");
    const series = readSeries(parseIcs(cancelled).events!, "team")!;
    expect(findOccurrence(series, tuesday)?.kind).toBe("cancelled");
  });

  it("rejects conflicting exceptions", () => {
    const conflicting = file.replace(
      "RRULE:FREQ=WEEKLY",
      "RRULE:FREQ=WEEKLY\r\nEXDATE;TZID=Europe/Paris:20261208T090000",
    );
    expect(readSeries(parseIcs(conflicting).events!, "team")).toBeUndefined();
  });
});
