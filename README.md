# Day Planner

A simple personal planner. You plan each day as a list of tasks, close the day, and unfinished work rolls over to the next one. A completed archive and an analytics page come with it.

There are no dependencies or build step: it's plain HTML, CSS and JavaScript, and data is saved in the browser (localStorage).

## Run locally

```bash
cd day-planner
python3 -m http.server 5173
```

Then open http://localhost:5173.

**On your phone (same Wi-Fi):** find your Mac's IP address with `ipconfig getifaddr en0`, then open `http://<that-ip>:5173` on the phone.
Over a plain IP address, offline mode and "install as app" are turned off, because browsers allow those only on `localhost` or HTTPS. Both turn on once the app is deployed.
Without sync, data is stored **per browser**: each device keeps its own copy.

## Run tests

```bash
npm test
```

## Features (V1)

- **Plan:** add tasks to any day, edit, delete and reorder them (drag on desktop, ↑/↓ in the task sheet on mobile), and move them to another day.
- **Quick add:** "Call bank tomorrow #work !" puts the task on tomorrow, tags it `work`, and marks it ★ priority.
- **Statuses:** done, dropped (never counts against you) and pending. Any task can have a note or comment.
- **Close day:** the "Close today" button shows a summary and takes an optional one-line reflection. Days you didn't close are closed **automatically** at midnight, or the next time you open the app, and unfinished tasks move to today with a "↻ N×" carry-over count.
- **Daily habits:** recurring tasks set to daily are marked *missed* instead of piling up. Weekly and monthly ones carry over normally.
- **Completed:** a searchable archive of every finished task, filterable by date range and tag.
- **Analytics:** day, month and year views showing completed tasks, success rate, planned, carried over and dropped counts, and a streak. Also a per-tag breakdown and a "most postponed" list.
  Success rate = done ÷ planned, with dropped tasks excluded. A task carried over counts as "planned, not done" on each day it was moved off.
- **Settings:** recurring tasks (daily, weekly on chosen days, or monthly), streak target %, JSON backup and restore, and CSV export.
- **PWA:** works offline and can be installed to your home screen (needs localhost or HTTPS).

## Project layout

```
index.html              app shell
css/styles.css          styles (light + dark mode)
js/store.js             all data + business logic (no DOM) — swap storage here for sync later
js/app.js               UI: routing, day view, completed, analytics, settings
js/sync.js              sign-in (email code) + cloud sync via Supabase REST
js/config.js            Supabase URL + anon key (empty = no sync)
supabase/schema.sql     database table + row-level security
sw.js, manifest.webmanifest, icons/   offline + install support
tests/                  unit tests for the logic and the two-device sync merge
```

## Live site

https://say-binary.github.io/day-planner/ is deployed by GitHub Pages from the `main` branch. Push to `main` and the site updates in about a minute.

## Sync across devices

Sign in under **Settings → Sync** with an emailed 6-digit code, and tasks sync between your phone and computer through Supabase. To set up the backend, follow [SUPABASE_SETUP.md](SUPABASE_SETUP.md), then put the project URL and anon key in `js/config.js`.

How it works:
- The app always reads and writes local storage first, so it's instant and works offline. Changes are pushed about a second after you make them, and pulled when the app opens, comes back to the foreground, reconnects, or every minute while it's open.
- Every task, day, recurring rule and setting carries an `updatedAt` timestamp. Merging keeps the newer copy, and deletes win over older edits (they're recorded as tombstones). Edits made offline on two devices therefore combine instead of overwriting each other.
- "Erase all data" and "Restore backup" apply to every synced device.

## Next steps

- **V2 deadlines:** each task already has a `dueAt` field reserved for "by afternoon", "by Friday" and so on.
