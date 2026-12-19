import { describe, expect, it } from "vitest";

import { isReadOnlyEvent } from "../readOnly";

const shared = { url: "/calendars/shared/", readOnly: true };
const own = { url: "/calendars/own/", readOnly: false };
const calendars = [own, shared];

describe("isReadOnlyEvent", () => {
  it("opens an event of a read-only calendar as a view", () => {
    expect(isReadOnlyEvent("edit", shared.url, calendars)).toBe(true);
  });

  it("opens an event of a writable calendar as a form", () => {
    expect(isReadOnlyEvent("edit", own.url, calendars)).toBe(false);
  });

  it("treats a calendar without the flag as writable", () => {
    expect(isReadOnlyEvent("edit", "/calendars/x/", [{ url: "/calendars/x/" }])).toBe(false);
  });

  it("opens a new event as a form", () => {
    expect(isReadOnlyEvent("create", shared.url, calendars)).toBe(false);
  });

  it("opens an event of an unknown calendar as a form", () => {
    expect(isReadOnlyEvent("edit", "/calendars/unknown/", calendars)).toBe(false);
    expect(isReadOnlyEvent("edit", "", calendars)).toBe(false);
  });
});
