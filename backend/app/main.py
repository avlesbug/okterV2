"""FastAPI entrypoint for okterV2 — serves /api/* and built React PWA assets."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.db.session import init_db
from app.routers import auth, dashboard, garmin, goals, invites, progression, schedules, sessions, workouts


@asynccontextmanager
async def lifespan(_: FastAPI):
    await init_db()
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="okterV2 API", version="0.1.0", lifespan=lifespan)

    app.add_middleware(GZipMiddleware, minimum_size=500)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok", "app": settings.app_name}

    app.include_router(auth.router)
    app.include_router(invites.router)
    app.include_router(garmin.router)
    app.include_router(dashboard.router)
    app.include_router(workouts.router)
    app.include_router(sessions.router)
    app.include_router(progression.router)
    app.include_router(schedules.router)
    app.include_router(goals.router)

    dist_dir = Path(settings.frontend_dist_dir)
    if dist_dir.is_dir() and (dist_dir / "index.html").is_file():
        assets_dir = dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Not found")
            no_cache_headers = {"Cache-Control": "no-cache, no-store, must-revalidate"}
            candidate = (dist_dir / full_path).resolve()
            if full_path and candidate.is_file() and str(candidate).startswith(str(dist_dir.resolve())):
                if full_path in ("sw.js", "registerSW.js", "manifest.webmanifest", "index.html"):
                    return FileResponse(candidate, headers=no_cache_headers)
                return FileResponse(candidate)
            index_file = dist_dir / "index.html"
            if not index_file.is_file():
                raise HTTPException(status_code=503, detail="Frontend is rebuilding — refresh in a second.")
            return FileResponse(index_file, headers=no_cache_headers)

    return app


app = create_app()
