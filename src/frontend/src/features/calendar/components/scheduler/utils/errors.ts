/**
 * Give the translation key of the message for a failed CalDAV call. The
 * failure is a CalDAV response or a thrown error, with or without an HTTP
 * status.
 */
export const getDavErrorMessageKey = (failure: unknown, fallback: string): string =>
  (failure as { status?: number } | null | undefined)?.status === 403
    ? "api.error.forbidden"
    : fallback;
