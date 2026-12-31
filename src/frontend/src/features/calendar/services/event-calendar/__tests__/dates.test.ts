/**
 * Grid dates in the hour that occurs twice at the end of daylight saving
 * time. In New York, 01:00 to 02:00 occurs twice on 2026-11-01.
 */
import { instantsFromCalendar } from "../dates";

const originalTimezone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "America/New_York";
});

afterAll(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

const MINUTE = 60_000;
const utc = (time: string) => new Date(`2026-11-01T${time}:00Z`);

/** Give a date as the grid does: move the local time, with no UTC offset. */
const onGrid = (date: Date, minutes = 0) =>
  new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes() + minutes,
  );

describe("instantsFromCalendar", () => {
  it.each([
    ["05:30", "05:45"],
    ["06:30", "06:45"],
    ["05:30", "06:30"],
    ["04:30", "06:15"],
    ["06:30", "07:30"],
  ])("keeps an unchanged event (%s to %s)", (start, end) => {
    const original = { start: utc(start), end: utc(end) };

    const grid = { start: onGrid(original.start), end: onGrid(original.end) };

    expect(instantsFromCalendar(grid, original)).toEqual(original);
  });

  it("keeps the duration of a drag that moves only its end into the hour", () => {
    // 01:30 to 02:00 EST, dragged back by 15 minutes.
    const original = { start: utc("06:30"), end: utc("07:00") };

    const grid = { start: onGrid(original.start, -15), end: onGrid(original.end, -15) };

    expect(instantsFromCalendar(grid, original)).toEqual({
      start: utc("06:15"),
      end: utc("06:45"),
    });
  });

  it("uses the second instant when the event ends after the hour", () => {
    // 01:30 to 01:45 EDT, dragged by 15 minutes. 01:45 to 02:00 is 15
    // minutes long in EST only.
    const original = { start: utc("05:30"), end: utc("05:45") };

    const grid = { start: onGrid(original.start, 15), end: onGrid(original.end, 15) };

    expect(instantsFromCalendar(grid, original)).toEqual({
      start: utc("06:45"),
      end: utc("07:00"),
    });
  });

  it.each([
    // 01:45 EDT to 01:15 EST, and 01:30 EDT to 01:30 EST.
    ["05:45", "06:15", "08:45", "09:15"],
    ["05:30", "06:30", "08:30", "09:30"],
  ])("keeps the duration of a drag away from the clock change (%s to %s)", (...times) => {
    const [from, to, start, end] = times.map(utc);
    const original = { start: from, end: to };

    const grid = { start: onGrid(original.start, 120), end: onGrid(original.end, 120) };

    expect(instantsFromCalendar(grid, original)).toEqual({ start, end });
  });

  it("follows a resize in the second hour", () => {
    const original = { start: utc("06:30"), end: utc("06:45") };

    const grid = { start: onGrid(original.start), end: onGrid(original.end, 10) };

    expect(instantsFromCalendar(grid, original)).toEqual({
      start: utc("06:30"),
      end: utc("06:55"),
    });
  });

  it("follows a resize of an event over the clock change", () => {
    // 01:45 EDT to 01:15 EST. The end moves by 15 minutes.
    const original = { start: utc("05:45"), end: utc("06:15") };

    const grid = { start: onGrid(original.start), end: onGrid(original.end, 15) };

    expect(instantsFromCalendar(grid, original)).toEqual({
      start: utc("05:45"),
      end: utc("06:30"),
    });
  });

  it("gives an end after the start for each short resize", () => {
    const failures: string[] = [];
    for (let from = 0; from < 300; from += 15) {
      for (const length of [15, 30, 60, 90, 120]) {
        for (let change = 15 - length; change <= 120; change += 15) {
          const start = new Date(utc("04:00").getTime() + from * MINUTE);
          const original = { start, end: new Date(start.getTime() + length * MINUTE) };
          const grid = { start: onGrid(start), end: onGrid(original.end, change) };
          const result = instantsFromCalendar(grid, original);
          if (result.start.getTime() !== start.getTime() || result.end <= result.start) {
            failures.push(`${start.toISOString()} +${length} resized by ${change}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps the duration of each short event after each short drag", () => {
    const failures: string[] = [];
    for (let from = 0; from < 300; from += 15) {
      for (const length of [15, 30, 45]) {
        for (let move = -180; move <= 180; move += 15) {
          const start = new Date(utc("04:00").getTime() + from * MINUTE);
          const original = { start, end: new Date(start.getTime() + length * MINUTE) };
          const grid = { start: onGrid(start, move), end: onGrid(original.end, move) };
          const local = grid.end.getTime() - grid.start.getTime();
          const result = instantsFromCalendar(grid, original);
          const elapsed = (result.end.getTime() - result.start.getTime()) / MINUTE;
          const sameStart = onGrid(result.start).getTime() === grid.start.getTime();
          // An event over the clock change has another local duration.
          const crosses = onGrid(original.end).getTime() - onGrid(start).getTime() < 0;
          if (!sameStart || (!crosses && elapsed !== length && local === length * MINUTE)) {
            failures.push(`${start.toISOString()} +${length} moved ${move}: ${elapsed}`);
          }
          if (elapsed <= 0) failures.push(`${start.toISOString()} reversed`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
