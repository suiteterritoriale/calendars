import { toWallClock } from "../helpers/timezone";

/**
 * Give the instant that has the wall-clock time `wall` ("fake UTC") in
 * `timezone`. Do not use it for a time in the hour of a DST change.
 */
export const fromWallClock = (wall: Date, timezone: string): Date => {
  const guess = wall.getTime() - (toWallClock(wall, timezone).getTime() - wall.getTime());
  const offset = toWallClock(new Date(guess), timezone).getTime() - guess;
  return new Date(wall.getTime() - offset);
};
