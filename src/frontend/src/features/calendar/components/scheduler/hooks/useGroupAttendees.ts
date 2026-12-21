import { useCallback, useEffect, useRef, useState } from "react";
import { APIError } from "@/features/api/APIError";
import { fetchGroupMembers } from "@/features/contacts/api/fetchGroupMembers";
import type { GroupSuggestion } from "@/features/contacts/types";
import { addPeople } from "../attendees-utils";

import type { IcsAttendee } from "ts-ics";

export interface GroupAttendees {
  /** The groups whose members are not added yet. */
  pending: GroupSuggestion[];
  /** The translation key of the last error, or null. */
  error: string | null;
  add: (group: GroupSuggestion) => void;
  cancel: (groupId: string) => void;
  cancelAll: () => void;
  clearError: () => void;
}

/**
 * Add the members of a group as attendees. The members come after a
 * request, so a group stays pending until the request ends or the user
 * cancels it. The state lives with the event, not with the attendee
 * field, so a pending group stays when the field closes.
 */
export function useGroupAttendees(
  attendees: IcsAttendee[],
  setAttendees: (attendees: IcsAttendee[]) => void,
  organizerEmail?: string,
): GroupAttendees {
  const [pending, setPending] = useState<GroupSuggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Each request has its own token. After a cancel and a new pick of the
  // same group, the answer of the first request must change nothing.
  const requests = useRef(new Map<string, symbol>());

  // The request ends after other changes to the attendees. It must add
  // the members to the list of that time, not to an old one.
  const latest = useRef({ attendees, setAttendees, organizerEmail });
  useEffect(() => {
    latest.current = { attendees, setAttendees, organizerEmail };
  });

  const cancel = useCallback((groupId: string) => {
    if (!requests.current.delete(groupId)) return;
    setPending((groups) => groups.filter((g) => g.id !== groupId));
  }, []);

  // Ends the request. Returns false when the request is no longer current.
  const end = useCallback(
    (groupId: string, token: symbol) => {
      if (requests.current.get(groupId) !== token) return false;
      cancel(groupId);
      return true;
    },
    [cancel],
  );

  const add = useCallback(
    async (group: GroupSuggestion) => {
      if (requests.current.has(group.id)) return;
      const token = Symbol(group.id);
      requests.current.set(group.id, token);
      setPending((groups) => [...groups, group]);
      setError(null);

      let members;
      try {
        members = await fetchGroupMembers(group.id);
      } catch (e) {
        if (!end(group.id, token)) return;
        const tooLarge = e instanceof APIError && e.code === 422;
        setError(
          tooLarge ? "calendar.attendees.groupTooLarge" : "calendar.attendees.groupUnavailable",
        );
        return;
      }
      if (!end(group.id, token)) return;
      if (members.length === 0) {
        setError("calendar.attendees.groupEmpty");
        return;
      }

      const current = latest.current;
      const next = addPeople(
        current.attendees,
        members.map(({ email, invitation_name }) => ({
          email: email.toLowerCase(),
          name: invitation_name,
        })),
        current.organizerEmail,
      );
      if (next === current.attendees) return;
      // Two groups can answer before the next render.
      current.attendees = next;
      current.setAttendees(next);
    },
    [end],
  );

  const cancelAll = useCallback(() => {
    requests.current.clear();
    setPending([]);
    setError(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return {
    pending,
    error,
    add: (group) => void add(group),
    cancel,
    cancelAll,
    clearError,
  };
}
