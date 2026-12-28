import { Temporal } from "@/model/temporal";
import { expectTypeOf } from "vitest";
import { moveToDate } from "../time";

describe("moveToDate", () => {
  it("keeps the second 02:30 when the date stays the same", () => {
    const start = Temporal.ZonedDateTime.from("2026-10-25T02:30+01:00[Europe/Paris]");
    const result = moveToDate(start, start.toPlainDate());
    expect(result?.toInstant().toString()).toBe("2026-10-25T01:30:00Z");
    expectTypeOf(moveToDate).parameter(1).toEqualTypeOf<ReturnType<typeof start.toPlainDate>>();
  });

  it("keeps the meeting at 09:00 when the offset changes", () => {
    const start = Temporal.ZonedDateTime.from("2026-03-28T09:00[Europe/Paris]");
    const result = moveToDate(start, Temporal.PlainDate.from("2026-03-29"));
    expect(result?.toString()).toBe("2026-03-29T09:00:00+02:00[Europe/Paris]");
  });

  it.each(["2026-03-29", "2026-10-25"])(
    "requires a choice for a missing or repeated 02:30 on %s",
    (day) => {
      const start = Temporal.ZonedDateTime.from("2026-01-17T02:30[Europe/Paris]");
      expect(moveToDate(start, Temporal.PlainDate.from(day))).toBeUndefined();
    },
  );
});
