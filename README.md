<p align="center">
  <img src="frontend/public/icon-192.png" alt="Økter" width="84" style="border-radius: 20px;" />
</p>

<h1 align="center">Økter</h1>

<p align="center">
  A mobile-first workout tracker PWA with automatic progressive overload, treadmill interval timing, and two-way <strong>Garmin Connect</strong> sync.
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Home Dashboard" width="195" />
  <img src="docs/screenshots/runner-strength.png" alt="Strength Runner" width="195" />
  <img src="docs/screenshots/runner-cardio.png" alt="Interval Runner" width="195" />
  <img src="docs/screenshots/progress.png" alt="Progression Charts" width="195" />
</p>

---

## Features

- **Two-way Garmin Connect sync** — Imports your Garmin workouts (split into Strength & Cardio), calendar schedule, current-year workout count, strength history, and official Personal Records. Exports finished workouts back to Garmin Connect as native `.FIT` files (with sets/reps/weights for strength, or calibrated distance, laps & pace graphs for treadmill/outdoor runs).
- **Exercise-by-exercise workout runner** — Step through sets and intervals with live rest/recovery timers, Screen Wake Lock, offline IndexedDB auto-save, and real-time animated drag-and-drop reordering.
- **Automatic progressive overload** — Configurable weight-bracket rules (e.g. `+1 kg` up to `20 kg`, `+2.5 kg` up to `100 kg`, `+5 kg` above) plus per-exercise overrides that automatically suggest your next target weight or reps.
- **Treadmill & interval mode** — Hands-free **Auto-advance** timer flow across runs, recoveries, and rests, live speed (`km/h` ↔ `min/km`) and distance derivation from elapsed time, plus a Finish calibration & **Edit Intervals** modal.
- **Goals & progression charts** — Yearly workout counter & goal (`103 / 300`), Lifting & Garmin Running PR goal cards with live progress percentages, and per-exercise weight / Est. 1RM / rep charts.
- **Recurring workout scheduling** — Schedule single, weekly, every-X-days, or monthly workouts alongside your Garmin calendar.
- **Invite-only multi-user auth** — Argon2id password hashing, `HttpOnly` JWT session cookies, Fernet-encrypted Garmin tokens at rest, and single-use invite links for friends.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, `vite-plugin-pwa`, Dexie (IndexedDB offline drafts)
- **Backend:** Python 3.12, FastAPI, SQLAlchemy 2 (async SQLite / PostgreSQL), `garminconnect`, `fit-tool`
- **Deployment:** Single Docker container on [Fly.io](https://fly.io) with persistent encrypted volume (SQLite WAL mode)

## Quick Start (Local)

```bash
# 1. Backend
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000

# 2. Frontend (separate terminal, or build once for :8000)
cd frontend
npm install
npm run dev      # http://localhost:5173 (proxies /api -> :8000)
# or:
npm run build    # serves full PWA directly from http://localhost:8000
```

Run backend tests:

```bash
cd backend && uv run pytest -v
```

## Deploy to Fly.io

```bash
fly apps create <your-app-name>
fly volumes create okter_data --region fra --size 1
fly secrets set SECRET_KEY="<random-secret>" TOKEN_ENCRYPTION_KEY="<fernet-key>"
fly deploy --ha=false
```
