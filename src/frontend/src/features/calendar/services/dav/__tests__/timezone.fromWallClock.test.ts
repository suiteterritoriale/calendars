import { fromWallClock, instantsAt } from "../helpers/timezone";

const wall = (iso: string) => new Date(`${iso}Z`);

describe("fromWallClock", () => {
  it.each([
    ["Europe/Paris", "2026-01-15T09:00:00", "2026-01-15T08:00:00.000Z"],
    ["Europe/Paris", "2026-07-15T09:00:00", "2026-07-15T07:00:00.000Z"],
    ["America/New_York", "2026-01-15T09:00:00", "2026-01-15T14:00:00.000Z"],
    ["America/New_York", "2026-07-15T09:00:00", "2026-07-15T13:00:00.000Z"],
    ["Europe/Paris", "2026-01-15T09:00:00.500", "2026-01-15T08:00:00.500Z"],
  ])("gives the instant of a wall-clock time in %s (%s)", (zone, time, expected) => {
    expect(fromWallClock(wall(time), zone).toISOString()).toBe(expected);
  });

  it("gives the instant of a wall-clock time just after a DST gap", () => {
    // The first guess is 08:30Z (04:30 EDT). Only the second one is correct.
    const instant = fromWallClock(wall("2026-03-08T03:30:00"), "America/New_York");
    expect(instant.toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it.each([
    // 02:30 does not exist. 03:30 CEST is 01:30Z.
    ["Europe/Paris", "2026-03-29T02:30:00", "2026-03-29T01:30:00.000Z"],
    // 02:30 does not exist. 03:30 EDT is 07:30Z.
    ["America/New_York", "2026-03-08T02:30:00", "2026-03-08T07:30:00.000Z"],
    ["America/New_York", "2026-03-08T02:30:00.500", "2026-03-08T07:30:00.500Z"],
  ])("gives the instant after a DST gap in %s", (zone, time, expected) => {
    expect(fromWallClock(wall(time), zone).toISOString()).toBe(expected);
  });
});

describe("instantsAt", () => {
  it.each([
    ["Europe/Paris", "2026-10-25T02:30:00", ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"]],
    ["America/New_York", "2026-11-01T01:30:00", ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"]],
    ["Europe/Paris", "2026-10-25T03:00:00", ["2026-10-25T02:00:00Z"]],
    ["Europe/Paris", "2026-03-29T02:30:00", ["2026-03-29T01:30:00Z"]],
    ["UTC", "2026-10-25T02:30:00", ["2026-10-25T02:30:00Z"]],
  ])("gives the instants in %s of %s", (zone, time, expected) => {
    expect(instantsAt(wall(time), zone)).toEqual(expected.map((iso) => new Date(iso)));
  });
});
