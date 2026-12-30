import type { IcsDateObject, IcsEvent } from "ts-ics";

/** The times of a form, as wall-clock times in UTC fields ("fake UTC"). */
export interface FormTimes {
  start: IcsDateObject;
  end?: IcsEvent["end"] | null;
}

export const sameTimes = (a: FormTimes, b: FormTimes): boolean =>
  a.start.type === b.start.type &&
  a.start.date.getTime() === b.start.date.getTime() &&
  a.end?.date.getTime() === b.end?.date.getTime();
