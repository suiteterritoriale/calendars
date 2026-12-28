import type { CalendarDate, LocalDateTime } from "./time";

/** One meeting each month at the same local time, with no end date. */
export interface MonthlySeries {
  readonly timeZone: string;
  readonly start: LocalDateTime;
  readonly cancelled: readonly LocalDateTime[];
}

const monthOf = ({ year, month }: CalendarDate) => 12 * year + month;

function onDay(start: LocalDateTime, day: number): LocalDateTime {
  return { ...start, date: { ...start.date, day } };
}

/**
 * Plan a change of day for this and future meetings. The original start
 * identifies the first affected meeting. The old series ends before it.
 */
export function moveThisAndFuture(series: MonthlySeries, selected: LocalDateTime, newDay: number) {
  const { start, cancelled } = series;
  const first = monthOf(selected.date);
  // Only days 1 to 28 exist in every month. A change to the 31st, for
  // example, can remove a month and leave a cancellation without a match.
  if (!Number.isInteger(newDay) || newDay < 1 || newDay > 28 || start.date.day > 28) {
    return { kind: "unmatched" } as const;
  }
  const matches = (value: LocalDateTime) =>
    monthOf(value.date) >= monthOf(start.date) &&
    value.date.day === start.date.day &&
    value.hour === start.hour &&
    value.minute === start.minute &&
    value.second === start.second;
  if (
    !matches(selected) ||
    !cancelled.every(matches) ||
    cancelled.some((value) => monthOf(value.date) === first)
  ) {
    return { kind: "unmatched" } as const;
  }

  return {
    kind: "split",
    before:
      first === monthOf(start.date)
        ? undefined
        : {
            ...series,
            endExclusive: selected,
            cancelled: cancelled.filter((value) => monthOf(value.date) < first),
          },
    after: {
      ...series,
      start: onDay(selected, newDay),
      cancelled: cancelled
        .filter((value) => monthOf(value.date) > first)
        .map((value) => onDay(value, newDay)),
    },
  } as const;
}
