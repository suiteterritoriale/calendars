import { describe, expect, it } from "vitest";
import type { IcsEvent } from "ts-ics";

import { listsOnlyTheUser, showsGuestsToEachOther } from "../guestListVisibility";

const meeting = (...emails: string[]): Partial<IcsEvent> => ({
  organizer: { email: "org@x.test" },
  attendees: [
    { email: "org@x.test" },
    { email: "room@x.test", cutype: "ROOM" },
    { email: "projector@x.test", cutype: "RESOURCE" },
    ...emails.map((email) => ({ email })),
  ],
});

describe("showsGuestsToEachOther", () => {
  it("needs 2 guests besides the organizer, the rooms and the resources", () => {
    expect(showsGuestsToEachOther(meeting("a@x.test"))).toBe(false);
    expect(showsGuestsToEachOther(meeting("a@x.test", "b@x.test"))).toBe(true);
    expect(showsGuestsToEachOther(null)).toBe(false);
  });
});

describe("listsOnlyTheUser", () => {
  it("is true for the copy of a guest", () => {
    expect(listsOnlyTheUser(meeting("Me@x.test"), ["me@x.test"])).toBe(true);
    expect(listsOnlyTheUser(meeting("me@x.test", "box@x.test"), ["me@x.test", "box@x.test"])).toBe(
      true,
    );
  });

  it("is false for a sharee who sees the whole list", () => {
    expect(listsOnlyTheUser(meeting("me@x.test", "b@x.test"), ["me@x.test"])).toBe(false);
    expect(listsOnlyTheUser(meeting("b@x.test"), ["me@x.test"])).toBe(false);
    expect(listsOnlyTheUser(meeting(), ["me@x.test"])).toBe(false);
  });
});
