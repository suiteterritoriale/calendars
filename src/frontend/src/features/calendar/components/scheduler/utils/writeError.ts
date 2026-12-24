import { DavCallError } from "../../../services/dav/caldav-helpers";

/**
 * Give the translation key of the message for a failed write. A 403 means
 * that the user can no longer write to the calendar, for example after the
 * owner shares it again in read-only mode.
 */
export const writeErrorKey = (status: number | undefined, fallback: string): string =>
  status === 403 ? "api.error.forbidden" : fallback;

/** Give the translation key of the message for a write that throws. */
export const thrownWriteErrorKey = (error: unknown): string =>
  writeErrorKey(error instanceof DavCallError ? error.status : undefined, "api.error.unexpected");
