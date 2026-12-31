/**
 * The answers of the guests after an edit on the grid, for each format of
 * the stored dates. The browser is in Paris, where 02:00 to 03:00 occurs
 * twice on 2026-10-25.
 */
import { CalDavService } from "../CalDavService";
import { EventCalendarAdapter } from "../../event-calendar/EventCalendarAdapter";
import { parseIcs } from "../helpers/ics";

const TZ = "Europe/Paris";
const CAL = "http://srv/cal/A/";
const EVENT_URL = `${CAL}evt.ics`;

vi.hoisted(() => vi.stubEnv("TZ", "Europe/Paris"));

afterAll(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const icsOf = (start: string, end: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261001T000000Z",
    `DTSTART${start}`,
    `DTEND${end}`,
    "SUMMARY:Meeting",
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

/**
 * Save the event as the grid does, with a new title and `move`, a new
 * local start and end. The expansion of the server gives `instants`.
 */
const save = async (ics: string, instants: [string, string], move?: [string, string]) => {
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, init) =>
      init?.method === "GET"
        ? new Response(ics, { headers: { ETag: '"1"' } })
        : new Response(null, { status: 204 }),
    );
  const service = new CalDavService();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (service as any)._calendars.set(CAL, { url: CAL });
  await service.fetchEvent(EVENT_URL);

  const adapter = new EventCalendarAdapter();
  const [start, end] = instants.map((d) => ({ type: "DATE-TIME" as const, date: new Date(d) }));
  const expanded = { ...parseIcs(ics).events![0], start, end, duration: undefined };
  const grid = adapter.icsEventToEventCalendarEvent(expanded, CAL, EVENT_URL);
  const [newStart, newEnd] = move ?? [grid.start, grid.end!];
  const edited = { ...grid, title: "New title", start: newStart, end: newEnd };

  const result = await service.updateEvent({
    eventUrl: EVENT_URL,
    event: adapter.toIcsEvent(edited, { defaultTimezone: TZ }),
  });

  expect(result.success).toBe(true);
  const body = String(fetchMock.mock.calls.find(([, i]) => i?.method === "PUT")![1]!.body);
  const lines = body.replace(/\r\n /g, "").split("\r\n");
  const partstatOf = (email: string) =>
    /PARTSTAT=([A-Z-]+)/.exec(
      lines.find((l) => l.startsWith("ATTENDEE") && l.endsWith(email))!,
    )![1];
  expect(partstatOf("org@x.test")).toBe("ACCEPTED");
  const event = lines.slice(lines.indexOf("BEGIN:VEVENT"));
  const dtstart = event.find((l) => l.startsWith("DTSTART"))!.replace(";VALUE=DATE-TIME", "");
  return { dtstart, guest: partstatOf("guest@x.test") };
};

describe("CalDavService.updateEvent, answers after an edit", () => {
  it("resets them when the new UTC time equals the old local time", async () => {
    const ics = icsOf(`;TZID=${TZ}:20261025T003000`, `;TZID=${TZ}:20261025T004500`);

    const saved = await save(
      ics,
      ["2026-10-24T22:30:00Z", "2026-10-24T22:45:00Z"],
      ["2026-10-25T02:30:00", "2026-10-25T02:45:00"],
    );

    expect(saved).toEqual({ dtstart: "DTSTART:20261025T003000Z", guest: "NEEDS-ACTION" });
  });

  it("resets them when the new local time equals the old UTC time", async () => {
    // 09:00Z is 10:00 in Paris. The event moves to 09:00 in Paris.
    const saved = await save(
      icsOf(":20261210T090000Z", ":20261210T100000Z"),
      ["2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z"],
      ["2026-12-10T09:00:00", "2026-12-10T10:00:00"],
    );

    expect(saved).toEqual({
      dtstart: `DTSTART;TZID=${TZ}:20261210T090000`,
      guest: "NEEDS-ACTION",
    });
  });

  it.each([
    // The first date is the same, but in summer the meetings move by an hour.
    [
      "resets them when a UTC series gets a TZID",
      ":20261210T090000Z",
      ":20261210T100000Z",
      "NEEDS-ACTION",
    ],
    [
      "keeps them after a title edit of a TZID series",
      `;TZID=${TZ}:20261210T100000`,
      `;TZID=${TZ}:20261210T110000`,
      "ACCEPTED",
    ],
  ])("%s", async (_, start, end, guest) => {
    const ics = icsOf(start, end).replace("SUMMARY", "RRULE:FREQ=WEEKLY\r\nSUMMARY");

    const saved = await save(ics, ["2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z"]);

    expect(saved).toEqual({ dtstart: `DTSTART;TZID=${TZ}:20261210T100000`, guest });
  });

  const REPEATED = icsOf(`;TZID=${TZ}:20261025T023000`, `;TZID=${TZ}:20261025T024500`);
  it.each([
    [
      "a TZID event",
      icsOf(`;TZID=${TZ}:20261210T100000`, `;TZID=${TZ}:20261210T110000`),
      ["2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z"],
      `DTSTART;TZID=${TZ}:20261210T100000`,
    ],
    [
      "a UTC event",
      icsOf(":20261210T090000Z", ":20261210T100000Z"),
      ["2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z"],
      `DTSTART;TZID=${TZ}:20261210T100000`,
    ],
    [
      "an event with the TZID of another timezone",
      icsOf(";TZID=America/New_York:20261210T040000", ";TZID=America/New_York:20261210T050000"),
      ["2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z"],
      `DTSTART;TZID=${TZ}:20261210T100000`,
    ],
    [
      "a UTC event at the first 02:30",
      icsOf(":20261025T003000Z", ":20261025T004500Z"),
      ["2026-10-25T00:30:00Z", "2026-10-25T00:45:00Z"],
      "DTSTART:20261025T003000Z",
    ],
    [
      "a UTC event at the second 02:30",
      icsOf(":20261025T013000Z", ":20261025T014500Z"),
      ["2026-10-25T01:30:00Z", "2026-10-25T01:45:00Z"],
      "DTSTART:20261025T013000Z",
    ],
    [
      // SabreDAV reads this TZID date as the second 02:30, ts-ics as the first.
      "a TZID event at 02:30, second instant from the server",
      REPEATED,
      ["2026-10-25T01:30:00Z", "2026-10-25T01:45:00Z"],
      `DTSTART;TZID=${TZ}:20261025T023000`,
    ],
    [
      "a TZID event at 02:30, first instant from the server",
      REPEATED,
      ["2026-10-25T00:30:00Z", "2026-10-25T00:45:00Z"],
      `DTSTART;TZID=${TZ}:20261025T023000`,
    ],
  ] as [string, string, [string, string], string][])(
    "keeps them after a title edit of %s",
    async (_, ics, instants, dtstart) => {
      expect(await save(ics, instants)).toEqual({ dtstart, guest: "ACCEPTED" });
    },
  );
});
