/**
 * A "this and future" change that leaves no occurrence in the old series.
 * The server makes such a series a single event on its first date, so a
 * deleted meeting would come back.
 */
import { act } from "react";
import type { IcsEvent } from "ts-ics";

import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import type { EventCalendarEventDropInfo } from "../../../../services/dav/types/event-calendar";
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

const replaced = ['PUT old "v1"'];

describe("useSchedulerHandlers, this and future with no earlier occurrence", () => {
  it.each([
    ["delete", ['DELETE old "v1"']],
    ["edit", replaced],
    ["drag", replaced],
  ] as const)("leaves one series when the first date is deleted (%s)", async (name, expected) => {
    const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY, NEXT_MONDAY]);

    await actions[name]();

    expect(requests).toEqual(expected);
  });

  it.each([
    ["delete", ['DELETE old "v1"']],
    ["edit", replaced],
    ["drag", replaced],
  ] as const)("leaves one series from its first date (%s)", async (name, expected) => {
    const { actions, requests } = open(series(), MONDAY, [MONDAY, WEDNESDAY]);

    await actions[name]();

    expect(requests).toEqual(expected);
  });

  it.each(["delete", "edit", "drag"] as const)(
    "keeps the old series when an earlier date remains (%s)",
    async (name) => {
      const { actions, requests } = open(series(MONDAY), NEXT_MONDAY, [WEDNESDAY, NEXT_MONDAY]);

      await actions[name]();

      expect(requests[0]).toBe('PUT old "v1"');
      expect(requests.slice(1)).toEqual(name === "delete" ? [] : ["PUT new null"]);
    },
  );

  it.each(["delete", "edit", "drag"] as const)(
    "writes nothing when the server gives no date (%s)",
    async (name) => {
      const { actions, requests } = open(series(MONDAY), WEDNESDAY, []);

      await actions[name]();

      expect(requests).toEqual([]);
    },
  );

  it.each([
    ["edit", "2026-12-09T09:00:00Z", "New"],
    ["drag", "2026-12-09T10:00:00Z", "Meeting"],
  ] as const)("updates the series with the same UID (%s)", async (name, start, summary) => {
    // A room refuses a second series while the first one has the reservation.
    const { actions, bodies } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY]);

    await actions[name]();

    const events = parseIcs(bodies[0]).events!;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ uid: "evt", summary, sequence: 1 });
    expect(events[0].start.date).toEqual(new Date(start));
    expect(bodies[0]).toContain("RRULE:");
    expect(bodies[0]).not.toContain("EXDATE");
  });

  it("moves the series to another calendar, with the same UID", async () => {
    const { actions, requests, bodies } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], {
      target: OTHER_CAL,
    });

    await actions.edit();

    expect(requests).toEqual(['MOVE old "v1"', 'PUT moved "v1"']);
    expect(bodies[0]).toContain("UID:evt");
  });

  it.each([
    ["keeps", "in a move of all the series", WEDNESDAY, [WEDNESDAY], ["guest@x.fr", "me@x.fr"]],
    ["removes", "in a new series", NEXT_MONDAY, [WEDNESDAY, NEXT_MONDAY], ["guest@x.fr"]],
  ])("%s the previous organizer %s", async (_, _case, opened, dates, expected) => {
    const meeting = series(MONDAY).replace(
      "SUMMARY",
      "ORGANIZER:mailto:me@x.fr\r\nATTENDEE:mailto:guest@x.fr\r\nSUMMARY",
    );
    // The form removes the previous organizer from the attendees.
    const changes = {
      organizer: { email: "team@x.fr" },
      attendees: [{ email: "guest@x.fr" }],
    };
    const { actions, bodies } = open(meeting, opened, dates, { target: OTHER_CAL, changes });

    await actions.edit();

    const [master] = parseIcs(bodies.at(-1)!).events!;
    expect(master.organizer?.email).toBe("team@x.fr");
    expect(master.attendees?.map((a) => a.email)).toEqual(expected);
  });

  it.each([
    ["edit", 412],
    ["drag", 412],
    ["edit", 500],
    ["drag", 500],
  ] as const)("writes nothing more when the server refuses (%s, %i)", async (name, update) => {
    const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], { update });

    await actions[name]();

    expect(requests).toEqual(replaced);
  });
});
