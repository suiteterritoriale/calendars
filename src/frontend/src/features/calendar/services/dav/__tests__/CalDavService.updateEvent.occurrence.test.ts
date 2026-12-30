/**
 * A drag gives updateEvent the date of the occurrence as the grid shows it.
 * The write must change this occurrence only.
 */
import { CalDavService } from "../CalDavService";
import { EventCalendarAdapter } from "../EventCalendarAdapter";
import { parseIcs } from "../helpers/ics";

const calendarUrl = "http://srv/cal/A/";
const eventUrl = `${calendarUrl}team.ics`;

const occurrence = (date: string, summary: string) => [
  "BEGIN:VEVENT",
  "UID:team",
  "DTSTAMP:20261001T000000Z",
  `RECURRENCE-ID:${date}`,
  `DTSTART:${date}`,
  "DURATION:PT30M",
  `SUMMARY:${summary}`,
  "END:VEVENT",
];

const fileOf = (...events: string[][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    ...events.flat(),
    "END:VCALENDAR",
    "",
  ].join("\r\n");

/** Save the occurrence `selected`, as the grid gives it, over `file`. */
const save = async (file: string, selected: string[]) => {
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "PUT") writes.push(String(init.body));
    return new Response(init.method === "GET" ? file : null, { headers: { etag: '"v"' } });
  });
  const service = new CalDavService();
  service["_calendars"].set(calendarUrl, {
    url: calendarUrl,
    displayName: "Calendar",
    includeInAvailability: true,
  });
  await service.fetchEvent(eventUrl);
  const adapter = new EventCalendarAdapter();
  const [event] = parseIcs(fileOf(selected)).events!;
  const shown = adapter.icsEventToEventCalendarEvent(event, calendarUrl, eventUrl);
  const result = await service.updateEvent({
    eventUrl,
    event: {
      ...adapter.toIcsEvent(shown, { defaultTimezone: "Europe/Paris" }),
      summary: "Changed",
    },
  });
  return { result, writes };
};

afterEach(() => vi.unstubAllGlobals());

describe("CalDavService.updateEvent for one occurrence of an invitation", () => {
  const first = occurrence("20261025T003000Z", "First");
  const second = occurrence("20261025T013000Z", "Second");
  const later = occurrence("20261207T080000Z", "Later");

  it.each([
    ["on another day", later, ["First", "Second", "Changed"]],
    ["in the first repeated hour", first, ["Changed", "Second", "Later"]],
    ["in the second repeated hour", second, ["First", "Changed", "Later"]],
  ])("changes only the one %s", async (_name, selected, expected) => {
    const { writes } = await save(fileOf(first, second, later), selected);
    expect(parseIcs(writes[0]).events!.map((e) => e.summary)).toEqual(expected);
    const recurrenceIds = writes[0].match(/^RECURRENCE-ID.*:(\d{8}T\d{6}Z)\r$/gm);
    expect(recurrenceIds).toHaveLength(3);
  });

  it.each([
    ["does not have the occurrence", fileOf(first, later)],
    ["has the date twice", fileOf(second, occurrence("20261025T013000Z", "Copy"))],
  ])("writes nothing when the file %s", async (_name, file) => {
    const { result, writes } = await save(file, second);
    expect(result.success).toBe(false);
    expect(writes).toHaveLength(0);
  });
});
