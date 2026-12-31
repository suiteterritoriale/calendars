/**
 * The event form in the hour that occurs twice at the end of daylight
 * saving time. 01:30 occurs twice in New York on 2026-11-01.
 */
import { act, type ChangeEvent } from "react";

import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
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

const summerDate = new Date("2027-07-01T10:00:00Z");
const nextSummer = {
  type: "DATE-TIME" as const,
  date: summerDate,
  local: { date: summerDate, timezone: "America/New_York", tzoffset: "-0400" },
};

const render = (tzoffset: string) => renderTimes(at("01:30", tzoffset), at("01:45", tzoffset));

const renderTimes = (start: IcsEvent["start"], end: IcsEvent["start"]) => {
  const event = {
    uid: "evt",
    summary: "Meeting",
    stamp: { date: new Date("2026-10-01T00:00:00Z") },
    start,
    end,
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

  it.each([
    ["later in the second hour", at("00:00", "-0400"), at("01:30", "-0500"), "06:45"],
    ["later in the first hour", at("00:00", "-0400"), at("01:30", "-0400"), "05:45"],
    ["back into the second hour", at("00:00", "-0400"), at("03:00", "-0500"), "06:45"],
    ["with a start in the second hour", at("01:00", "-0500"), at("01:30", "-0500"), "06:45"],
    // The end of the original event is in summer time of the next year.
    ["before the start with its old offset", at("01:00", "-0500"), nextSummer, "06:45"],
  ])("changes only the end: %s", (_, start, end, expected) => {
    const hook = renderTimes(start, end);

    act(() => hook.current.setEndDateTime("2026-11-01T01:45"));
    const saved = hook.current.toIcsEvent();

    expect(toOccurrenceInstant(saved.start)).toEqual(toOccurrenceInstant(start));
    expect(toOccurrenceInstant(saved.end!)).toEqual(new Date(`2026-11-01T${expected}:00Z`));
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
