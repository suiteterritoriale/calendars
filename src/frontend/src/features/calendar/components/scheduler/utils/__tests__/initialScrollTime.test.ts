import { getInitialScrollTime } from "../initialScrollTime";

const at = (hours: number, minutes = 0) => new Date(2026, 11, 28, hours, minutes);

describe("getInitialScrollTime", () => {
  // A height of 724px shows 13 hours: from 7:00 to 20:00.
  it.each([
    ["the morning", at(10, 30), 724, "07:00"],
    ["the end of the working day", at(17, 8), 724, "07:00"],
    ["the evening, below the view", at(22, 20), 724, "22:20"],
    ["the night, above the view", at(5, 5), 724, "05:05"],
    ["the afternoon in a short window", at(17), 484, "17:00"],
  ])("opens at the right time in %s", (_, now, height, expected) => {
    expect(getInitialScrollTime(now, height)).toBe(expected);
  });
});
