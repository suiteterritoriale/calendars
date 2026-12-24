/**
 * Give the translation key of the message for a failed write. The failure
 * is a CalDAV response or a thrown error, with or without an HTTP status.
 */
export const writeErrorKey = (failure: unknown, fallback: string): string =>
  (failure as { status?: number } | null | undefined)?.status === 403
    ? "api.error.forbidden"
    : fallback;
