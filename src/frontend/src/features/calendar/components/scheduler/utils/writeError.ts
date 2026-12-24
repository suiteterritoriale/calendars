import { DavCallError } from "../../../services/dav/caldav-helpers";

/** Give the translation key of the message for a write that fails with this HTTP status. */
export const writeErrorKey = (status: number | undefined, fallback: string): string =>
  status === 403 ? "api.error.forbidden" : fallback;

/** Give the translation key of the message for a write that throws. */
export const thrownWriteErrorKey = (error: unknown): string =>
  writeErrorKey(error instanceof DavCallError ? error.status : undefined, "api.error.unexpected");
