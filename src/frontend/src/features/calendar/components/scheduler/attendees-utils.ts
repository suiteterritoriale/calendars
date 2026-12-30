import type { IcsAttendee } from "ts-ics";
import type { ContactSuggestion } from "@/features/contacts/types";

/**
 * Filter search results to exclude already-added attendees
 * and the organizer email. A group stays, because its members
 * are not known before the user picks it.
 */
export function filterSuggestions(
  searchResults: ContactSuggestion[],
  attendees: IcsAttendee[],
  organizerEmail?: string,
): ContactSuggestion[] {
  return searchResults.filter((contact) => {
    if (contact.kind === "group") return true;
    const email = contact.email?.toLowerCase();
    if (!email) return false;
    if (attendees.some((a) => a.email.toLowerCase() === email)) return false;
    if (organizerEmail && email === organizerEmail.toLowerCase()) return false;
    return true;
  });
}

export const isValidEmail = (email: string): boolean => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
};

/**
 * Make a display name safe for the CN parameter of an attendee.
 * ts-ics writes the name without quotes, so the name cannot contain
 * a quote, a colon, a semicolon or a comma.
 */
export const toAttendeeName = (name: string): string => name.replace(/[":;,\s]+/g, " ").trim();

/**
 * Add invitees to an attendee list. An invitee who is already in the
 * list, or who is the organizer, is not added. The addresses must be in
 * lowercase. Returns the same list when nobody is added.
 */
export function addInvitees(
  attendees: IcsAttendee[],
  invitees: { email: string; name?: string }[],
  organizerEmail?: string,
): IcsAttendee[] {
  const present = new Set(attendees.map((a) => a.email.toLowerCase()));
  const organizerAddress = organizerEmail?.toLowerCase();
  const added = invitees
    .filter(({ email }) => {
      // Two cards of a group can hold the same address.
      if (present.has(email) || email === organizerAddress) return false;
      present.add(email);
      return true;
    })
    .map(({ email, name }): IcsAttendee => {
      const safeName = name && toAttendeeName(name);
      return {
        email,
        partstat: "NEEDS-ACTION",
        rsvp: true,
        role: "REQ-PARTICIPANT",
        ...(safeName && { name: safeName }),
      };
    });
  return added.length === 0 ? attendees : [...attendees, ...added];
}

interface ParsedAttendee {
  email: string;
  name?: string;
}

interface ParsedAttendeeList {
  /** Valid addresses, in lowercase, without duplicates. */
  attendees: ParsedAttendee[];
  /** Tokens that are not a valid address, as the user wrote them. */
  invalid: string[];
}

// A quoted name can contain a separator, for example "Doe, Jane" <jane@x.org>.
const LIST_ENTRY = /(?:"[^"]*"|[^,;\n\r\t])+/g;
const NAMED_ADDRESS = /((?:"[^"]*"|[^<>"])*)<([^<>]*)>/g;

const splitWords = (text: string): string[] => text.match(/(?:"[^"]*"|\S)+/g) ?? [];

// A fully quoted address before `<` is a name, as in `'jane@x.org' <jane@x.org>`.
const isPlainAddress = (word: string): boolean => isValidEmail(word) && !/^(["']).*\1$/.test(word);

/**
 * Parse a list of email addresses.
 * The separators are the comma, the semicolon, the newline and the tab.
 * Spaces also separate plain addresses.
 * An entry can have the form `Name <email@host>`.
 */
export function parseAttendeeList(text: string): ParsedAttendeeList {
  const attendees: ParsedAttendee[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  const add = (token: string, address: string, name?: string) => {
    const email = address.trim().toLowerCase();
    if (!isValidEmail(email)) {
      invalid.push(token);
      return;
    }
    if (seen.has(email)) return;
    seen.add(email);
    attendees.push({ email, ...(name && { name }) });
  };

  const addPlain = (words: string[]) => words.forEach((word) => add(word, word));

  for (const entry of text.match(LIST_ENTRY) ?? []) {
    let end = 0;
    // Without `<` there is no named entry, and the search is slow on a long entry.
    const named = entry.includes("<") ? entry.matchAll(NAMED_ADDRESS) : [];
    for (const match of named) {
      // A malformed part before the match, as in `bad <broken <a@x.org>`.
      addPlain(splitWords(entry.slice(end, match.index)));

      const words = splitWords(match[1]);
      // The name starts after the last plain address, as in `a@x.org Jane <jane@x.org>`.
      let nameStart = words.length;
      while (nameStart > 0 && !isPlainAddress(words[nameStart - 1])) nameStart--;
      addPlain(words.slice(0, nameStart));

      const rawName = words.slice(nameStart).join(" ");
      const name = rawName.replace(/^(["'])(.*)\1$/, "$2").trim();
      add(`${rawName} <${match[2]}>`.trim(), match[2], name);
      end = match.index + match[0].length;
    }
    addPlain(splitWords(entry.slice(end)));
  }

  return { attendees, invalid };
}

/**
 * Counts the valid addresses of `text` that are not attendees or the
 * organizer yet: the addresses that wait for Enter. A search such as "ali"
 * is not an address: it does not count.
 */
export function countPendingAttendees(
  text: string,
  attendees: { email: string }[],
  organizerEmail?: string,
): number {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  const present = new Set(attendees.map((a) => a.email.toLowerCase()));
  present.add(organizerEmail?.toLowerCase() ?? "");
  return parseAttendeeList(trimmed).attendees.filter(({ email }) => !present.has(email)).length;
}
