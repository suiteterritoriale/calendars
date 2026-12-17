import { describe, expect, it } from "vitest";

import { guestsWhoCanView } from "../guestsWhoCanView";

const guests = [
  { email: "Reader@x.test", name: "Reader" },
  { email: "busy@x.test" },
  { email: "editor@x.test" },
  { email: "declined@x.test" },
  { email: "stranger@x.test" },
];

describe("guestsWhoCanView", () => {
  it("returns the guests who can read the calendar", () => {
    const viewers = guestsWhoCanView(guests, [
      { href: "mailto:reader@x.test", privilege: "read", status: "accepted" },
      { href: "mailto:busy@x.test", privilege: "freebusy", status: "accepted" },
      {
        href: "/caldav/principals/users/editor%40x.test/",
        privilege: "read-write",
        status: "pending",
      },
      { href: "mailto:declined@x.test", privilege: "read", status: "declined" },
    ]);

    expect(viewers.map((v) => v.email)).toEqual(["Reader@x.test", "editor@x.test"]);
  });

  it("leaves out the read-only sharees when the event is not public", () => {
    const sharees = [
      { href: "mailto:reader@x.test", privilege: "read" as const, status: "accepted" as const },
      {
        href: "mailto:editor@x.test",
        privilege: "read-write" as const,
        status: "accepted" as const,
      },
      { href: "mailto:busy@x.test", privilege: "freebusy" as const, status: "accepted" as const },
    ];

    for (const visibility of ["CONFIDENTIAL", "PRIVATE"] as const) {
      const viewers = guestsWhoCanView(guests, sharees, visibility);
      expect(viewers.map((v) => v.email)).toEqual(["editor@x.test"]);
    }
  });

  it("returns nobody without sharees", () => {
    expect(guestsWhoCanView(guests)).toEqual([]);
  });
});
