import { describe, expect, it } from "vitest";
import type { IcsEvent } from "ts-ics";

import { EventCalendarAdapter } from "../EventCalendarAdapter";

const event = (attendees: IcsEvent["attendees"], organizer = "org@example.com"): IcsEvent => ({
  uid: "uid-1",
  stamp: { date: new Date(Date.UTC(2026, 11, 1)) },
  start: { date: new Date(Date.UTC(2026, 11, 10, 10)) },
  end: { date: new Date(Date.UTC(2026, 11, 10, 11)) },
  summary: "Meeting",
  organizer: { email: organizer },
  attendees,
});

const classesFor = (icsEvent: IcsEvent, identity?: string) =>
  new EventCalendarAdapter().icsEventToEventCalendarEvent(icsEvent, "/cal/", undefined, undefined, {
    identity,
  }).classNames;

describe("unanswered invitation class", () => {
  it("marks an event that the identity did not answer", () => {
    const icsEvent = event([{ email: "Box@example.com", partstat: "NEEDS-ACTION" }]);
    expect(classesFor(icsEvent, "box@example.com")).toEqual(["ec-unanswered"]);
  });

  it("treats a missing PARTSTAT as no answer", () => {
    expect(classesFor(event([{ email: "box@example.com" }]), "box@example.com")).toEqual([
      "ec-unanswered",
    ]);
  });

  it("does not mark an answered event", () => {
    const icsEvent = event([{ email: "box@example.com", partstat: "ACCEPTED" }]);
    expect(classesFor(icsEvent, "box@example.com")).toBeUndefined();
  });

  it("uses the answer of a duplicate attendee", () => {
    const icsEvent = event([
      { email: "box@example.com", partstat: "NEEDS-ACTION" },
      { email: "BOX@example.com", partstat: "ACCEPTED" },
    ]);
    expect(classesFor(icsEvent, "box@example.com")).toBeUndefined();
  });

  it("does not mark a cancelled event", () => {
    const icsEvent = {
      ...event([{ email: "box@example.com", partstat: "NEEDS-ACTION" }]),
      status: "CANCELLED" as const,
    };
    expect(classesFor(icsEvent, "box@example.com")).toBeUndefined();
  });

  it("does not mark an event that the identity organizes", () => {
    const icsEvent = event(
      [{ email: "guest@example.com", partstat: "NEEDS-ACTION" }],
      "box@example.com",
    );
    expect(classesFor(icsEvent, "box@example.com")).toBeUndefined();
  });

  it("does not mark an event without the identity or without an identity", () => {
    const icsEvent = event([{ email: "guest@example.com", partstat: "NEEDS-ACTION" }]);
    expect(classesFor(icsEvent, "box@example.com")).toBeUndefined();
    expect(classesFor(icsEvent)).toBeUndefined();
  });
});
