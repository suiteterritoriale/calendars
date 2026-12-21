/** A contact that the attendee field suggests: a person or an organization. */
export interface PersonSuggestion {
  /** The JSContact kind. A user of the organization is an individual. */
  kind: "individual" | "org";
  /**
   * The account id for a user of the organization. The email address for a
   * contact from Contacts, also when an account has this address.
   */
  id: string;
  email: string;
  /** The name to show to the user. It can come from their address book. */
  full_name: string;
  /**
   * The account name to put in the invitation, or an empty string. The
   * names of the personal address book stay private.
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
