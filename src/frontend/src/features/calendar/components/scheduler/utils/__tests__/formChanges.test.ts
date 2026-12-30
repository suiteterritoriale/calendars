import { formValuesKey, type EventFormValues } from "../formChanges";

const values: EventFormValues = {
  title: "Team meeting",
  description: "",
  location: "",
  startDateTime: "2026-12-10T10:00",
  endDateTime: "2026-12-10T11:00",
  isAllDay: false,
  calendarUrl: "/calendars/own/",
  attendees: [{ email: "Alice@example.com" }, { email: "bob@example.com" }],
  recurrence: undefined,
  alarms: [],
  videoConferenceUrl: "",
  attachments: [],
  status: "CONFIRMED",
  visibility: "PUBLIC",
  availability: "OPAQUE",
  hideAttendees: false,
};

describe("formValuesKey", () => {
  it("gives the same key for the same values", () => {
    expect(formValuesKey({ ...values })).toBe(formValuesKey(values));
  });

  it("ignores the order and the case of the attendees", () => {
    const reordered = {
      ...values,
      attendees: [{ email: "bob@example.com" }, { email: "alice@example.com" }],
    };
    expect(formValuesKey(reordered)).toBe(formValuesKey(values));
  });

  it("counts the answer of an attendee, with no answer as NEEDS-ACTION", () => {
    const answered = {
      ...values,
      attendees: [{ email: "alice@example.com", partstat: "ACCEPTED" }],
    };
    const pending = {
      ...values,
      attendees: [{ email: "alice@example.com", partstat: "NEEDS-ACTION" }],
    };
    const unanswered = { ...values, attendees: [{ email: "alice@example.com" }] };
    expect(formValuesKey(pending)).not.toBe(formValuesKey(answered));
    expect(formValuesKey(unanswered)).toBe(formValuesKey(pending));
  });

  it("counts the role of a person, with no role as REQ-PARTICIPANT", () => {
    const withRole = (role?: string) => ({
      ...values,
      attendees: [{ email: "alice@example.com", role }],
    });
    expect(formValuesKey(withRole("OPT-PARTICIPANT"))).not.toBe(
      formValuesKey(withRole("REQ-PARTICIPANT")),
    );
    expect(formValuesKey(withRole())).toBe(formValuesKey(withRole("REQ-PARTICIPANT")));
  });

  it("ignores the role of a resource", () => {
    const room = (role?: string) => ({
      ...values,
      attendees: [{ email: "Room@example.com", role }],
    });
    const resources = new Set(["room@example.com"]);
    expect(formValuesKey(room("NON-PARTICIPANT"), resources)).toBe(
      formValuesKey(room("REQ-PARTICIPANT"), resources),
    );
  });

  it("ignores the order of the weekdays of a recurrence", () => {
    const rule = (days: ("MO" | "WE")[]) => ({
      ...values,
      recurrence: { frequency: "WEEKLY" as const, byDay: days.map((day) => ({ day })) },
    });
    expect(formValuesKey(rule(["WE", "MO"]))).toBe(formValuesKey(rule(["MO", "WE"])));
    expect(formValuesKey(rule(["MO"]))).not.toBe(formValuesKey(rule(["MO", "WE"])));
  });

  it("ignores the order of the keys of a recurrence", () => {
    const parsed = {
      ...values,
      recurrence: { frequency: "WEEKLY" as const, byDay: [{ day: "MO" as const }], interval: 2 },
    };
    const edited = {
      ...values,
      recurrence: { frequency: "WEEKLY" as const, interval: 2, byDay: [{ day: "MO" as const }] },
    };
    expect(formValuesKey(edited)).toBe(formValuesKey(parsed));
  });

  it("ignores the defaults of a recurrence", () => {
    const parsed = { ...values, recurrence: { frequency: "WEEKLY" as const } };
    const edited = {
      ...values,
      recurrence: { frequency: "WEEKLY" as const, interval: 1, byDay: [], until: undefined },
    };
    expect(formValuesKey(edited)).toBe(formValuesKey(parsed));
    expect(
      formValuesKey({ ...values, recurrence: { frequency: "WEEKLY" as const, interval: 2 } }),
    ).not.toBe(formValuesKey(parsed));
  });

  it("changes with a value or an attendee", () => {
    expect(formValuesKey({ ...values, title: "Other" })).not.toBe(formValuesKey(values));
    expect(formValuesKey({ ...values, attendees: [{ email: "alice@example.com" }] })).not.toBe(
      formValuesKey(values),
    );
  });
});
