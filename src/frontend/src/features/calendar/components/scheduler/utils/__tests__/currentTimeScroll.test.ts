import { showCurrentTime } from "../currentTimeScroll";

const HOUR = 48;
const OPENING_TOP = 6.75 * HOUR;

/** Time grid with the layout of the library: a sticky header above 24 hours. */
const buildGrid = (now: number, height: number, header: number) => {
  const container = document.createElement("div");
  container.innerHTML = `<div class="ec-time-grid"><div class="ec-main">
    <div class="ec-header"></div><div class="ec-now-indicator"></div></div></div>`;
  const grid = container.querySelector<HTMLElement>(".ec-main")!;
  const size = { header };
  const maxTop = () => size.header + 24 * HOUR - height;
  let scrollTop = Math.min(OPENING_TOP, maxTop());
  Object.defineProperties(grid, {
    clientHeight: { get: () => height },
    scrollHeight: { get: () => size.header + 24 * HOUR },
    scrollTop: {
      get: () => scrollTop,
      set: (top: number) => (scrollTop = Math.max(0, Math.min(top, maxTop()))),
    },
  });
  Object.defineProperty(container.querySelector(".ec-header"), "offsetHeight", {
    get: () => size.header,
  });
  const markerTop = () => size.header + now * HOUR - scrollTop;
  container.querySelector(".ec-now-indicator")!.getBoundingClientRect = () =>
    ({ top: markerTop() }) as DOMRect;
  const isMarkerVisible = () => markerTop() >= size.header && markerTop() < height;
  return { container, grid, size, isMarkerVisible };
};

describe("showCurrentTime", () => {
  it("stays at the opening time when the current time is in view", () => {
    const { container, grid } = buildGrid(17, 724, 62);
    showCurrentTime(container, null);
    expect(grid.scrollTop).toBe(OPENING_TOP);
  });

  it.each([
    ["in the evening", 22.3, 724, 62],
    ["at night", 5, 724, 62],
    ["in a short window", 19.75, 484, 62],
    ["under many all-day events", 19.75, 724, 217],
  ])("shows the current time %s", (_, now, height, header) => {
    const { container, isMarkerVisible } = buildGrid(now, height, header);
    expect(isMarkerVisible()).toBe(false);
    showCurrentTime(container, null);
    expect(isMarkerVisible()).toBe(true);
  });

  it("shows the current time again when all-day events load after the first scroll", () => {
    const { container, size, isMarkerVisible } = buildGrid(22.3, 724, 62);
    const lastScrollTop = showCurrentTime(container, null);
    size.header = 217;
    expect(isMarkerVisible()).toBe(false);
    showCurrentTime(container, lastScrollTop);
    expect(isMarkerVisible()).toBe(true);
  });

  it.each([
    ["to another time", 100],
    ["back to the opening time", OPENING_TOP],
  ])("does not override a manual scroll %s", (_, top) => {
    const { container, grid } = buildGrid(22.3, 724, 62);
    const lastScrollTop = showCurrentTime(container, null);
    grid.scrollTop = top;
    showCurrentTime(container, lastScrollTop);
    expect(grid.scrollTop).toBe(top);
  });
});
