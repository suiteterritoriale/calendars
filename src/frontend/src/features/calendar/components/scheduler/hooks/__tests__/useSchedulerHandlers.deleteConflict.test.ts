/**
 * A delete that removes the whole event, when another client changes the
 * event at the same time. The server is a small fake that checks If-Match.
 */
import { act } from "react";

import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import type { RecurringDeleteOption } from "../../types";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL = "http://srv/cal/A/";
const EVENT_URL = `${CAL}evt.ics`;

/** A daily series at 09:00 UTC from `start`. 2026-12-08 is deleted. */
const daily = (until: string, start = "20261207T090000Z") =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261201T000000Z",
    `DTSTART:${start}`,
    "DURATION:PT1H",
    `RRULE:FREQ=DAILY;UNTIL=${until}`,
    "EXDATE:20261208T090000Z",
    "SUMMARY:Daily",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const SHORT = daily("20261208T090000Z");
const EXTENDED = daily("20261231T090000Z");

const expansion = (dates: string[]) => {
  const events = dates.map((date) =>
    [
      "BEGIN:VEVENT",
      "UID:evt",
      "DTSTAMP:20261201T000000Z",
      `RECURRENCE-ID:${date}`,
      `DTSTART:${date}`,
      "DURATION:PT1H",
      "SUMMARY:Daily",
      "END:VEVENT",
    ].join("\r\n"),
  );
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", ...events, "END:VCALENDAR"];
  return `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"><d:response>
<d:href>/cal/A/evt.ics</d:href><d:propstat><d:prop><d:getetag>"x"</d:getetag>
<cal:calendar-data>${ics.join("\r\n")}</cal:calendar-data></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
};

/** The dates of the first two days, as the server expands `ics`. */
const datesOf = (ics: string) =>
  ics === EXTENDED ? ["20261207T090000Z", "20261209T090000Z"] : ["20261207T090000Z"];

/**
 * A server with one event. Each entry of `edits` is the content that
 * another client writes just before a DELETE arrives. `null` deletes it.
 */
const fakeServer = (initial: string, edits: (string | null)[]) => {
  let stored: string | null = initial;
  let version = 1;
  const pending = [...edits];
  const requests: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const method = init!.method!;
    const ifMatch = new Headers(init!.headers).get("If-Match");
    requests.push(method);
    if (method === "DELETE" && pending.length) {
      stored = pending.shift()!;
      version += 1;
    }
    if (method === "REPORT") {
      return new Response(expansion(datesOf(stored!)), {
        status: 207,
        headers: { "Content-Type": "application/xml" },
      });
    }
    // SabreDAV checks If-Match first, also for a missing event.
    if (ifMatch && (stored === null || ifMatch !== `"v${version}"`)) {
      return new Response(null, { status: 412 });
    }
    if (stored === null) return new Response(null, { status: 404 });
    if (method === "GET") return new Response(stored, { headers: { ETag: `"v${version}"` } });
    stored = method === "PUT" ? String(init!.body) : null;
    version += 1;
    return new Response(null, { status: 204, headers: { ETag: `"v${version}"` } });
  });
  return { requests, stored: () => stored };
};

const remove = async (option: RecurringDeleteOption, recurrenceId?: boolean) => {
  const adapter = new EventCalendarAdapter();
  const instant = new Date("2026-12-07T09:00:00Z");
  const [event] = parseIcs(SHORT).events!;
  const grid = adapter.icsEventToEventCalendarEvent(event, CAL, EVENT_URL);
  grid.extendedProps!.recurrenceId = recurrenceId ? instant : undefined;
  const opened = adapter.toIcsEvent(grid, { defaultTimezone: "Europe/Paris" });
  const hook = renderHook(() =>
    useSchedulerHandlers({
      adapter,
      caldavService: new CalDavService(),
      calendarRef: { current: null },
      calendarUrl: CAL,
      modalState: {
        isOpen: true,
        mode: "edit",
        event: opened,
        calendarUrl: CAL,
        eventUrl: EVENT_URL,
        etag: '"v1"',
      },
      setModalState: vi.fn(),
    }),
  );
  let error: unknown;
  await act(async () => {
    error = await hook.current.handleModalDelete(opened, CAL, option).catch((e: unknown) => e);
  });
  return error;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSchedulerHandlers, a delete and a change at the same time", () => {
  it.each([
    ["an override", true],
    ["a regular occurrence", false],
  ])("keeps a series that another client extends (%s)", async (_, recurrenceId) => {
    const server = fakeServer(SHORT, [EXTENDED]);

    const error = await remove("this", recurrenceId);

    expect(error).toBeUndefined();
    expect(server.stored()).toContain("UNTIL=20261231T090000Z");
    expect(server.stored()).toMatch(/^EXDATE.*:20261207T090000Z/m);
    expect(server.requests.filter((m) => m === "DELETE")).toHaveLength(1);
  });

  it("keeps a single occurrence that another client moves before the delete", async () => {
    const once = SHORT.replace("UNTIL=20261208T090000Z", "COUNT=1");
    const moved = once.replace("DTSTART:20261207", "DTSTART:20261210");
    const server = fakeServer(moved, []);

    expect(await remove("this", true)).toBeUndefined();
    expect(server.requests).not.toContain("DELETE");
    expect(server.stored()).toMatch(/^DTSTART.*:20261210T090000Z/m);
  });

  it("deletes a changed event after a new check", async () => {
    const renamed = SHORT.replace("SUMMARY:Daily", "SUMMARY:Renamed");
    const server = fakeServer(SHORT, [renamed]);

    const error = await remove("this", true);

    expect(error).toBeUndefined();
    expect(server.stored()).toBeNull();
    expect(server.requests.filter((m) => m === "REPORT")).toHaveLength(2);
  });

  it("reports the conflict when the event changes again", async () => {
    const renamed = SHORT.replace("SUMMARY:Daily", "SUMMARY:Renamed");
    const server = fakeServer(SHORT, [renamed, EXTENDED]);

    const error = await remove("this", true);

    expect(error).toMatchObject({ status: 412 });
    expect(server.stored()).toBe(EXTENDED);
  });

  it("accepts an event that another client deletes", async () => {
    const server = fakeServer(SHORT, [null]);

    expect(await remove("this", true)).toBeUndefined();
    expect(server.stored()).toBeNull();
  });

  it("keeps the dates that another client adds before the first one", async () => {
    const earlier = daily("20261208T090000Z", "20261201T090000Z");
    const server = fakeServer(SHORT, [earlier]);

    const error = await remove("future", true);

    expect(error).toBeUndefined();
    expect(server.stored()).toMatch(/^DTSTART.*:20261201T090000Z/m);
    expect(server.stored()).toContain("UNTIL=20261206T235959Z");
  });

  it.each(["this", "future"] as const)(
    "keeps another event that replaces the series (%s)",
    async (option) => {
      const other = SHORT.replace("UID:evt", "UID:other");
      const server = fakeServer(SHORT, [other]);

      expect(await remove(option)).toBeInstanceOf(Error);
      expect(server.stored()).toBe(other);
    },
  );

  it("deletes the whole series on request, also after a change", async () => {
    const server = fakeServer(SHORT, [EXTENDED]);

    expect(await remove("all", true)).toBeUndefined();
    expect(server.stored()).toBeNull();
  });
});
