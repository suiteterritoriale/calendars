// TypeScript supplies the types. Only browsers without Temporal need the polyfill.
export const Temporal = globalThis.Temporal ?? (await import("@js-temporal/polyfill")).Temporal;
