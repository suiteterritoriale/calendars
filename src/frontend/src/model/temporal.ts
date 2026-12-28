import type { Temporal as TemporalAPI } from "@js-temporal/polyfill";

// The frontend targets browsers both with and without native Temporal.
const host = globalThis as typeof globalThis & { Temporal?: typeof TemporalAPI };

export const Temporal = host.Temporal ?? (await import("@js-temporal/polyfill")).Temporal;
