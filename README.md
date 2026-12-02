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
Data is stored **per browser**: your phone and your laptop each keep their own copy until sync is added.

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
sw.js, manifest.webmanifest, icons/   offline + install support
tests/store.test.mjs    unit tests for the logic
```

## Going live (next steps)

1. **Host it as-is:** drag the `day-planner` folder onto Netlify, Vercel or GitHub Pages. You get HTTPS, so offline mode and install work. Data still stays on each device.
2. **Sync across devices:** add login and a small backend such as Supabase or Firebase. `store.js` already takes a storage adapter, so the swap is limited to that one file.
3. **V2 deadlines:** each task already has a `dueAt` field reserved for "by afternoon", "by Friday" and so on.
