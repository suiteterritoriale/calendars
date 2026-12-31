/**
 * A "this and future" change that leaves no occurrence in the old series.
 * The server makes such a series a single event on its first date, so a
 * deleted meeting would come back.
 */
import { act } from "react";
import type { IcsEvent } from "ts-ics";

import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import type { EventCalendarEventDropInfo } from "../../../../services/event-calendar/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL = "http://srv/cal/A/";
const OTHER_CAL = "http://srv/cal/B/";
const EVENT_URL = `${CAL}evt.ics`;
const MONDAY = "20261207T090000Z";
const WEDNESDAY = "20261209T090000Z";
const NEXT_MONDAY = "20261214T090000Z";

/** Mondays and Wednesdays at 09:00 UTC. */
const series = (...excluded: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261201T000000Z",
    `DTSTART:${MONDAY}`,
    "DTEND:20261207T100000Z",
    "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6",
    ...excluded.map((date) => `EXDATE:${date}`),
    "SUMMARY:Meeting",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const toDate = (value: string) =>
  new Date(value.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z"));

/** Open the occurrence at `opened`. The server expands the series to `dates`. */
const open = (
  ics: string,
  opened: string,
  dates: string[],
  { update = 204, target = CAL, changes = {} as Pick<IcsEvent, "organizer" | "attendees"> } = {},
) => {
  const requests: string[] = [];
  const bodies: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const method = init!.method!;
    if (method === "GET") return new Response(ics, { headers: { ETag: '"v1"' } });
    const ifMatch = new Headers(init!.headers).get("If-Match");
    const known: Record<string, string> = { [EVENT_URL]: "old", [`${OTHER_CAL}evt.ics`]: "moved" };
    requests.push(`${method} ${known[String(url)] ?? "new"} ${ifMatch}`);
    if (method === "PUT") bodies.push(init!.body as string);
    return new Response(null, { status: method === "PUT" ? update : 204 });
  });
  const service = new CalDavService();
  [CAL, OTHER_CAL].forEach((url) =>
    service["_calendars"].set(url, { url, displayName: "A", includeInAvailability: true }),
  );
  vi.spyOn(service, "fetchOccurrenceDates").mockResolvedValue({
    success: true,
    data: dates.map(toDate),
  });
  const adapter = new EventCalendarAdapter();
  const [master] = parseIcs(ics).events!;
  const start = toDate(opened);
  const shown = adapter.icsEventToEventCalendarEvent(
    {
      ...master,
      start: { type: "DATE-TIME", date: start },
      end: { type: "DATE-TIME", date: new Date(start.getTime() + 3_600_000) },
    } as typeof master,
    CAL,
    EVENT_URL,
  );
  shown.extendedProps!.etag = '"v1"';
  const event = adapter.toIcsEvent(shown, { defaultTimezone: "Europe/Paris" });
  const hook = renderHook(() =>
    useSchedulerHandlers({
      adapter,
      caldavService: service,
      calendarRef: { current: null },
      calendarUrl: CAL,
      modalState: {
        isOpen: true,
        mode: "edit",
        event,
        calendarUrl: CAL,
        eventUrl: EVENT_URL,
        etag: '"v1"',
      },
      setModalState: vi.fn(),
    }),
  );
  const run = (change: () => Promise<unknown>) =>
    act(async () => {
      await change().catch(() => undefined);
    });
  const actions = {
    delete: () => run(() => hook.current.handleModalDelete(event, CAL, "future")),
    edit: () =>
      run(() =>
        hook.current.handleModalSave(
          { ...event, summary: "New", ...changes },
          target,
          "future",
          event,
        ),
      ),
    drag: async () => {
      const later = (value: Date | string) => new Date(new Date(value).getTime() + 3_600_000);
      const info = {
        event: { ...shown, start: later(shown.start), end: later(shown.end!) },
        oldEvent: shown,
        revert: vi.fn(),
      } as unknown as EventCalendarEventDropInfo;
      await run(async () => hook.current.handleEventDrop(info));
      await run(() => hook.current.handlePendingRecurringConfirm("future"));
    },
  };
  return { actions, requests, bodies };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSchedulerHandlers, this and future with no earlier occurrence", () => {
  it("deletes the series when the first date is deleted", async () => {
    const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY, NEXT_MONDAY]);

    await actions.delete();

    expect(requests).toEqual(['DELETE old "v1"']);
  });

  it.each([
    ["edit", "2026-12-09T09:00:00Z", "New"],
    ["drag", "2026-12-09T10:00:00Z", "Meeting"],
  ] as const)("updates the series with the same UID (%s)", async (name, start, summary) => {
    // A room refuses a second series while the first one has the reservation.
    const { actions, requests, bodies } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY]);

    await actions[name]();

    expect(requests).toEqual(['PUT old "v1"']);
    const events = parseIcs(bodies[0]).events!;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ uid: "evt", summary, sequence: 1 });
    expect(events[0].start.date).toEqual(new Date(start));
    expect(bodies[0]).toContain("RRULE:");
    expect(bodies[0]).not.toContain("EXDATE");
  });

  it.each([
    ["updates the series from its first date", series(), MONDAY, [MONDAY], ['PUT old "v1"']],
    [
      "makes a new series when an earlier date remains",
      series(MONDAY),
      NEXT_MONDAY,
      [WEDNESDAY, NEXT_MONDAY],
      ['PUT old "v1"', "PUT new null"],
    ],
    ["writes nothing when the server gives no date", series(MONDAY), WEDNESDAY, [], []],
  ])("%s", async (_, ics, opened, dates, expected) => {
    const { actions, requests } = open(ics, opened, dates);

    await actions.edit();

    expect(requests).toEqual(expected);
  });

  it.each([
    [
      "keeps the previous organizer when it moves all the series",
      WEDNESDAY,
      [WEDNESDAY],
      ['MOVE old "v1"', 'PUT moved "v1"'],
      ["guest@x.fr", "me@x.fr"],
    ],
    [
      "removes the previous organizer from a new series",
      NEXT_MONDAY,
      [WEDNESDAY, NEXT_MONDAY],
      ['PUT old "v1"', "PUT new null"],
      ["guest@x.fr"],
    ],
  ])("%s", async (_, opened, dates, expectedRequests, attendees) => {
    const meeting = series(MONDAY).replace(
      "SUMMARY",
      "ORGANIZER:mailto:me@x.fr\r\nATTENDEE:mailto:guest@x.fr\r\nSUMMARY",
    );
    // The form removes the previous organizer from the attendees.
    const changes = {
      organizer: { email: "team@x.fr" },
      attendees: [{ email: "guest@x.fr" }],
    };
    const { actions, requests, bodies } = open(meeting, opened, dates, {
      target: OTHER_CAL,
      changes,
    });

    await actions.edit();

    expect(requests).toEqual(expectedRequests);
    const [master] = parseIcs(bodies.at(-1)!).events!;
    expect(master.organizer?.email).toBe("team@x.fr");
    expect(master.attendees?.map((a) => a.email)).toEqual(attendees);
  });

  it("writes nothing more when the server refuses the update", async () => {
    const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], { update: 412 });

    await actions.edit();

    expect(requests).toEqual(['PUT old "v1"']);
  });
});
