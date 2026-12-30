# Calendars frontend

This is the Calendars frontend, built with [Vite](https://vite.dev/) and [TanStack Router](https://tanstack.com/router/).

## Getting Started

Run these commands from the root of the repository. The first time, prepare the
project and start all the services:

```bash
make bootstrap
```

After that, start the services with:

```bash
make start
```

Open [http://localhost:8930](http://localhost:8930).

Routes are file-based under `src/routes/`. The TanStack Router code generator
produces `src/routes.gen.ts` as part of `npm run dev` / `npm run build`.

## Useful scripts

`make start` runs the development server. Run the other scripts in the container
with `bin/front`, for example `bin/front npm run test`. `bin/front` does not
publish ports, so you cannot open the server of `dev` or `preview` with it.

- `npm run dev` — start the Vite dev server.
- `npm run build` — type-check and produce a production build in `dist/`.
- `npm run preview` — preview the production build locally.
- `npm run test` — run the Vitest test suite.
- `npm run lint` — type-check, then lint with oxlint.
- `npm run ts:check` — run TypeScript in `--noEmit` mode.
- `npm run analyze` — build with the rollup bundle visualizer.
