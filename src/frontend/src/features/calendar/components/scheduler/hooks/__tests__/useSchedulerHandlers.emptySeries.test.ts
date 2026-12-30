/**
 * A "this and future" change that leaves no occurrence in the old series.
 * The server makes such a series a single event on its first date, so a
 * deleted meeting would come back.
 */
import { act } from "react";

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
  { create = 201, remove = 204, undo = 204, newEtag = '"n1"' } = {},
) => {
  const requests: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const method = init!.method!;
    if (method === "GET") return new Response(ics, { headers: { ETag: '"v1"' } });
    const ifMatch = new Headers(init!.headers).get("If-Match");
    requests.push(
      `${method} ${String(url) === EVENT_URL ? `old ${ifMatch}` : method === "PUT" ? "new" : `new ${ifMatch}`}`,
    );
    if (method === "PUT") {
      return new Response(null, { status: create, headers: newEtag ? { ETag: newEtag } : {} });
    }
    return new Response(null, { status: String(url) === EVENT_URL ? remove : undo });
  });
  const service = new CalDavService();
  service["_calendars"].set(CAL, { url: CAL, displayName: "A", includeInAvailability: true });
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
      run(() => hook.current.handleModalSave({ ...event, summary: "New" }, CAL, "future", event)),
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
  return { actions, requests };
};

afterEach(() => {
  vi.restoreAllMocks();
});

const replaced = ["PUT new", 'DELETE old "v1"'];

describe("useSchedulerHandlers, this and future with no earlier occurrence", () => {
  it.each([
    ["delete", ['DELETE old "v1"']],
    ["edit", replaced],
    ["drag", replaced],
  ] as const)(
    "removes the old series when the first date is deleted (%s)",
    async (name, expected) => {
      const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY, NEXT_MONDAY]);

      await actions[name]();

      expect(requests).toEqual(expected);
    },
  );

  it.each([
    ["delete", ['DELETE old "v1"']],
    ["edit", replaced],
    ["drag", replaced],
  ] as const)("removes the old series from its first date (%s)", async (name, expected) => {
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
      expect(requests.some((r) => r.startsWith("DELETE"))).toBe(false);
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

  it.each(["edit", "drag"] as const)(
    "keeps the old series when the new one fails (%s)",
    async (name) => {
      const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], { create: 500 });

      await actions[name]();

      expect(requests).toEqual(["PUT new"]);
    },
  );

  it.each([
    ["edit", 412, [...replaced, 'DELETE new "n1"']],
    ["drag", 412, [...replaced, 'DELETE new "n1"']],
    // The server can fail after the delete.
    ["edit", 500, replaced],
    ["drag", 500, replaced],
  ] as const)(
    "does not leave a copy or lose the series (%s, %i)",
    async (name, remove, expected) => {
      const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], { remove });

      await actions[name]();

      expect(requests).toEqual(expected);
    },
  );

  it.each(["edit", "drag"] as const)(
    "keeps the changes of another client in the new series (%s)",
    async (name) => {
      const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], {
        remove: 412,
        undo: 412,
      });

      await actions[name]();

      expect(requests).toEqual([...replaced, 'DELETE new "n1"']);
    },
  );

  it("keeps the new series when its version is not known", async () => {
    const { actions, requests } = open(series(MONDAY), WEDNESDAY, [WEDNESDAY], {
      remove: 412,
      newEtag: "",
    });

    await actions.edit();

    expect(requests).toEqual(replaced);
  });
});
