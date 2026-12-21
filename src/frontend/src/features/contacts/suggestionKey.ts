import type { ContactSuggestion } from "./types";

/**
 * A key that is unique among the suggestions of one search. A group has an
 * id. A contact has no id: a search lists each address once.
 */
export const suggestionKey = (suggestion: ContactSuggestion): string =>
  suggestion.kind === "group"
    ? `group:${suggestion.id}`
    : `contact:${suggestion.email.toLowerCase()}`;
