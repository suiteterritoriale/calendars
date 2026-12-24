/**
 * The event form in the hour that occurs twice at the end of daylight
 * saving time. 01:30 occurs twice in New York on 2026-11-01.
 */
import { act, type ChangeEvent } from "react";

import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { toOccurrenceInstant } from "../../../../services/dav/helpers/timezone";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useEventForm } from "../useEventForm";

import type { IcsEvent } from "ts-ics";

// The form reads the browser timezone when its module loads.
const originalTimezone = vi.hoisted(() => {
  const original = process.env.TZ;
  process.env.TZ = "America/New_York";
  return original;
});

afterAll(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

const at = (time: string, tzoffset: string) => {
  const date = new Date(`2026-11-01T${time}:00Z`);
  return {
    type: "DATE-TIME" as const,
    date,
    local: { date, timezone: "America/New_York", tzoffset },
  };
};

const render = (tzoffset: string) => {
  const event = {
    uid: "evt",
    summary: "Meeting",
    stamp: { date: new Date("2026-10-01T00:00:00Z") },
    start: at("01:30", tzoffset),
    end: at("01:45", tzoffset),
  } as IcsEvent;
  const adapter = new EventCalendarAdapter();
  return renderHook(() =>
    useEventForm({ event, calendarUrl: "/cal/", adapter, organizer: undefined, mode: "edit" }),
  );
};

describe("useEventForm in the repeated hour", () => {
  it.each([
    ["-0400", "2026-11-01T05:30:00Z", "2026-11-01T05:45:00Z"],
    ["-0500", "2026-11-01T06:30:00Z", "2026-11-01T06:45:00Z"],
  ])("keeps the instants after a title edit (%s)", (tzoffset, start, end) => {
    const hook = render(tzoffset);

    act(() => hook.current.setTitle("New title"));
    const saved = hook.current.toIcsEvent();

    expect(toOccurrenceInstant(saved.start)).toEqual(new Date(start));
    expect(toOccurrenceInstant(saved.end!)).toEqual(new Date(end));
  });

  it.each([
    ["-0400", "2026-11-01T05:00:00Z", "2026-11-01T05:15:00Z"],
    ["-0500", "2026-11-01T06:00:00Z", "2026-11-01T06:15:00Z"],
  ])("keeps the duration after a move in the hour (%s)", (tzoffset, start, end) => {
    const hook = render(tzoffset);

    act(() =>
      hook.current.handleStartDateChange({
        target: { value: "2026-11-01T01:00" },
      } as ChangeEvent<HTMLInputElement>),
    );
    const saved = hook.current.toIcsEvent();

    expect(toOccurrenceInstant(saved.start)).toEqual(new Date(start));
    expect(toOccurrenceInstant(saved.end!)).toEqual(new Date(end));
  });

  it("takes the offset of the new date after a move out of the hour", () => {
    const hook = render("-0400");

    act(() =>
      hook.current.handleStartDateChange({
        target: { value: "2026-11-01T10:00" },
      } as ChangeEvent<HTMLInputElement>),
    );

    expect(toOccurrenceInstant(hook.current.toIcsEvent().start)).toEqual(
      new Date("2026-11-01T15:00:00Z"),
    );
  });
});
