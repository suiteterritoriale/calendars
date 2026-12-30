import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance, type i18n as I18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";

import type { CalDavCalendar } from "../../../services/dav/types/caldav-service";
import { Scheduler } from "../Scheduler";
import type { CalendarApi } from "../types";

const context = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("../../../contexts/CalendarContext", () => ({
  useCalendarContext: () => context.current,
}));
vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: undefined }) }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("../EventModal", () => ({ EventModal: () => null }));
vi.mock("../RecurringEditModal", () => ({ RecurringEditModal: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The calendar grid uses observers that jsdom does not have.
class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const calendar = { url: "/calendars/alice/default/" } as CalDavCalendar;
const calendarRef: { current: CalendarApi | null } = { current: null };
const services = {
  calendarRef,
  isConnected: true,
  visibleCalendarUrls: new Set([calendar.url]),
  caldavService: {
    getSchedulingCapabilities: vi.fn(),
    fetchEvents: vi.fn().mockResolvedValue({ success: true, data: [{ data: { events: [] } }] }),
  },
  adapter: {
    createCalendarColorMap: () => new Map(),
    toEventCalendarEvents: () => [
      { id: "meeting", start: new Date(2026, 11, 29, 10), end: new Date(2026, 11, 29, 11) },
    ],
  },
};

let root: Root;
let i18n: I18n;
let loadCalendars: () => void;

const App = () => {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [davCalendars, setDavCalendars] = useState<CalDavCalendar[]>([]);
  loadCalendars = () => setDavCalendars([calendar]);
  context.current = {
    ...services,
    currentDate,
    setCurrentDate,
    davCalendars,
    orderedCalendars: davCalendars,
  };
  return <Scheduler />;
};

const renderInView = async (view: string) => {
  localStorage.setItem("calendar-last-view", view);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CunninghamProvider>
          <App />
        </CunninghamProvider>
      </I18nextProvider>,
    ),
  );
};

const navigate = async (direction: "previous" | "next") => {
  const button = document.querySelector<HTMLButtonElement>(
    `[aria-label="calendar.navigation.${direction}"]`,
  );
  await act(async () => button!.click());
};

const openDayView = async () => {
  await act(async () => calendarRef.current!.setOption("view", "timeGridDay"));
  return calendarRef.current!.getView().currentStart;
};

describe("Scheduler date", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 10) });
    vi.stubGlobal("ResizeObserver", ObserverStub);
    vi.stubGlobal("IntersectionObserver", ObserverStub);
    i18n = createInstance();
    await i18n.init({ lng: "fr", resources: {} });
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(["timeGridWeek", "dayGridMonth"])(
    "opens the day view on today after a page load in %s",
    async (view) => {
      await renderInView(view);
      const grid = calendarRef.current;
      await act(async () => loadCalendars());

      expect(calendarRef.current).toBe(grid);
      expect(grid!.getEvents().map((event) => event.id)).toEqual(["meeting"]);

      expect(calendarRef.current!.getView().type).toBe(view);
      expect(await openDayView()).toEqual(new Date(2026, 11, 29));
    },
  );

  it("keeps the date of the user after a navigation before the calendars load", async () => {
    await renderInView("timeGridWeek");
    await navigate("next");
    await act(async () => loadCalendars());

    expect(calendarRef.current!.getView().currentStart).toEqual(new Date(2027, 0, 4));
    expect(calendarRef.current!.getEvents().map((event) => event.id)).toEqual(["meeting"]);
    expect(await openDayView()).toEqual(new Date(2027, 0, 5));
  });

  describe.each([
    ["Saturday", new Date(2027, 0, 2, 10)],
    ["Sunday", new Date(2027, 0, 3, 10)],
  ])("in the work week view on a %s", (_day, now) => {
    const weekStart = () => calendarRef.current!.getView().currentStart;

    beforeEach(async () => {
      vi.setSystemTime(now);
      await renderInView("timeGridWorkWeek");
      await act(async () => loadCalendars());
      expect(weekStart()).toEqual(new Date(2026, 11, 28));
    });

    it("goes to the next week", async () => {
      await navigate("next");
      expect(weekStart()).toEqual(new Date(2027, 0, 4));
      await navigate("next");
      expect(weekStart()).toEqual(new Date(2027, 0, 11));
    });

    it("goes to the previous week", async () => {
      await navigate("previous");
      expect(weekStart()).toEqual(new Date(2026, 11, 21));
    });
  });

  it("keeps the date of the user when the locale changes", async () => {
    await renderInView("timeGridWeek");
    await act(async () => loadCalendars());
    await navigate("next");
    await act(async () => {
      await i18n.changeLanguage("en");
    });

    // The week starts on Sunday in English.
    expect(calendarRef.current!.getView().currentStart).toEqual(new Date(2027, 0, 3));
    expect(await openDayView()).toEqual(new Date(2027, 0, 5));
  });
});
