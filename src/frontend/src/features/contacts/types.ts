/** A person that the attendee field suggests. */
export interface PersonSuggestion {
  kind: "user";
  /** The id of the user, or the email address when the person has no account. */
  id: string;
  email: string;
  /** The name to show to the user. It can come from their address book. */
  full_name: string;
  /**
   * The name the invitation gives the attendee: the name of their account.
   * Empty for a person known only by the address book of the user, whose
   * name for them stays private.
   */
  invitation_name: string;
}

/** A group of contacts that the attendee field suggests. */
export interface GroupSuggestion {
  kind: "group";
  id: string;
  name: string;
  /** The address of the group itself. Empty when the group has none. */
  email: string;
  /** The number of members. Null when it is not known. */
  members_count: number | null;
}

export type ContactSuggestion = PersonSuggestion | GroupSuggestion;
