import { vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("uses the host implementation without loading the polyfill", async () => {
  const native = {};
  vi.stubGlobal("Temporal", native);
  vi.doMock("@js-temporal/polyfill", () => {
    throw new Error("Unexpected polyfill import");
  });
  try {
    expect((await import("../temporal")).Temporal).toBe(native);
  } finally {
    vi.doUnmock("@js-temporal/polyfill");
  }
});

it("loads Temporal without changing the global object when the host lacks it", async () => {
  vi.stubGlobal("Temporal", undefined);
  const { Temporal } = await import("../temporal");
  expect(Temporal.PlainDate.from("2026-04-17").day).toBe(17);
  expect(Reflect.get(globalThis, "Temporal")).toBeUndefined();
});
