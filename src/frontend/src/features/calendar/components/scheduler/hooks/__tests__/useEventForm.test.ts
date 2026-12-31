import { act, useState } from "react";

import type { ResourcePrincipal } from "@/features/resources/api/useResourcePrincipals";
import type { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useEventForm } from "../useEventForm";

import type { IcsAttendee, IcsEvent } from "ts-ics";

const adapter = { getTimezoneOffset: () => "+0000" } as unknown as EventCalendarAdapter;
const organizer = { email: "organizer@example.com" };

const room: ResourcePrincipal = {
  id: "room",
  name: "Room",
  email: "room@resources.example.com",
  resourceType: "ROOM",
};

const person = (email: string) => ({ email, rsvp: true }) as IcsAttendee;

const render = (event: Partial<IcsEvent> | null, mode: "create" | "edit" = "create") =>
  renderHook(() => {
    const [availableResources, setAvailableResources] = useState<ResourcePrincipal[]>([]);
    const form = useEventForm({
      event,
      calendarUrl: "/calendars/user/default/",
      adapter,
      organizer,
      mode,
      availableResources,
    });
    return { form, setAvailableResources };
  });

describe("useEventForm", () => {
  it("keeps the attendees added before the resources load", () => {
    const hook = render(null);

    act(() => hook.current.form.setAttendees([person("a@example.com")]));
    act(() => hook.current.setAvailableResources([room]));

    expect(hook.current.form.attendees.map((a) => a.email)).toEqual(["a@example.com"]);
    expect(hook.current.form.toIcsEvent().attendees?.map((a) => a.email)).toEqual([
      "a@example.com",
    ]);
  });

  it("moves an attendee to the resources when the resources load", () => {
    const event = { attendees: [person("a@example.com"), person(room.email!)] };
    const hook = render(event, "edit");

    act(() =>
      hook.current.form.setAttendees([...hook.current.form.attendees, person("b@example.com")]),
    );
    act(() => hook.current.setAvailableResources([room]));

    expect(hook.current.form.attendees.map((a) => a.email)).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
    expect(hook.current.form.resources).toEqual([room]);
  });

  it("saves the address of a resource once, as a resource", () => {
    const hook = render(null);

    act(() => hook.current.form.setResources([room]));
    act(() => hook.current.form.setAttendees([person("a@example.com"), person(room.email!)]));

    const attendees = hook.current.form.toIcsEvent().attendees ?? [];
    expect(attendees.map((a) => [a.email, a.role])).toEqual([
      ["a@example.com", undefined],
      [room.email, "NON-PARTICIPANT"],
    ]);
  });
});
