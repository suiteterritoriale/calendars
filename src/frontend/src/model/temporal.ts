// This import supplies types only. It adds no JavaScript to the bundle.
import type { Temporal as TemporalAPI } from "@js-temporal/polyfill";

const host = globalThis as typeof globalThis & { Temporal?: typeof TemporalAPI };

// The browser downloads the polyfill only if it lacks native Temporal support.
export const Temporal = host.Temporal ?? (await import("@js-temporal/polyfill")).Temporal;
