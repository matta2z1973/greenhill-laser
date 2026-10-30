"""Kiosk web server: the only place a job can be started (FastAPI on 127.0.0.1).

Defences, because "start" moves a 100 W laser:
- The server refuses to bind anything but a loopback address.
- Every request must come from a loopback client and carry a loopback Host header
  (blocks DNS-rebinding pages from reaching the API through the kiosk browser).
- POSTs need the X-Greenhill-Kiosk header. Browsers only send custom headers
  cross-origin after a CORS preflight, which we never approve, so other web pages
  open on this PC cannot submit a Start.
"""

from __future__ import annotations

import ipaddress
from pathlib import Path
from datetime import datetime
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

import logging

from .agent import Agent, AgentError

log = logging.getLogger("greenhill_agent.kiosk")

KIOSK_HEADER = "x-greenhill-kiosk"
_PAGE = Path(__file__).with_name("kiosk.html")
_LOOPBACK_NAMES = {"localhost"}


def is_loopback(host: str | None) -> bool:
    if not host:
        return False
    if host in _LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def _host_without_port(host_header: str) -> str:
    if host_header.startswith("["):  # [::1]:8765
        return host_header.split("]")[0] + "]"
    return host_header.rsplit(":", 1)[0] if host_header.count(":") == 1 else host_header


def create_app(agent: Agent) -> FastAPI:
    app = FastAPI(title="Greenhill Laser kiosk", docs_url=None, redoc_url=None, openapi_url=None)
    page = _PAGE.read_text(encoding="utf-8")

    @app.middleware("http")
    async def local_only(request: Request, call_next):  # type: ignore[no-untyped-def]
        client = request.client.host if request.client else None
        host = _host_without_port(request.headers.get("host", ""))
        if not is_loopback(client) or not is_loopback(host):
            return JSONResponse({"error": "kiosk is local-only"}, status_code=403)
        if request.method == "POST" and request.headers.get(KIOSK_HEADER) != "1":
            return JSONResponse({"error": "missing kiosk header"}, status_code=403)
        return await call_next(request)

    def act(fn, *args: Any, log_args: tuple[Any, ...] | None = None) -> JSONResponse:  # type: ignore[no-untyped-def]
        # every operator action goes in the log (log_args: what to show instead of args,
        # e.g. never the firmware PIN)
        shown = args if log_args is None else log_args
        name = getattr(fn, "__name__", str(fn))
        log.info("kiosk: %s%s", name, "(" + ", ".join(map(repr, shown)) + ")" if shown else "")
        try:
            fn(*args)
        except AgentError as e:
            log.info("kiosk: %s refused: %s", name, e)
            return JSONResponse({"ok": False, "error": str(e), "state": agent.snapshot()},
                                status_code=409)
        return JSONResponse({"ok": True, "state": agent.snapshot()})

    @app.get("/", response_class=HTMLResponse)
    def index() -> HTMLResponse:
        # never framed by another page (it has Start); it frames only the web editor itself
        return HTMLResponse(page, headers={"Cache-Control": "no-store",
                                           "X-Frame-Options": "DENY",
                                           "Content-Security-Policy": "frame-ancestors 'none'"})

    @app.get("/favicon.ico")
    def favicon() -> Response:
        return Response(status_code=204)

    @app.get("/api/state")
    def state() -> dict[str, Any]:
        return agent.snapshot()

    @app.post("/api/start")
    def start() -> JSONResponse:
        return act(agent.start)

    @app.post("/api/pause")
    def pause() -> JSONResponse:
        return act(agent.pause)

    @app.post("/api/resume")
    def resume() -> JSONResponse:
        return act(agent.resume)

    @app.post("/api/stop")
    def stop() -> JSONResponse:
        return act(agent.stop)

    @app.post("/api/home")
    def home() -> JSONResponse:
        return act(agent.home)

    @app.post("/api/trace")
    def trace() -> JSONResponse:
        return act(agent.trace_boundary)

    @app.post("/api/recover")
    def recover() -> JSONResponse:
        return act(agent.recover)

    @app.post("/api/initialize-bed")
    def initialize_bed() -> JSONResponse:
        return act(agent.initialize_bed)

    @app.post("/api/initialize-bed/cancel")
    def cancel_bed_init() -> JSONResponse:
        return act(agent.cancel_bed_init)

    @app.post("/api/close-kiosk")
    def close_kiosk() -> JSONResponse:
        # closes only the kiosk's own Edge profile; the agent keeps running
        return act(agent.close_kiosk)

    @app.post("/api/firmware/flash")
    async def firmware_flash(request: Request) -> JSONResponse:
        # PIN in the body, never the URL (URLs end up in logs and browser history)
        try:
            body = await request.json()
            version, pin = str(body["version"]), str(body["pin"])
        except Exception:
            return JSONResponse({"ok": False, "error": "send version and pin"}, status_code=400)
        return act(agent.flash_firmware, version, pin, log_args=(version,))

    @app.post("/api/approve/{job_id}")
    async def approve(job_id: str, request: Request) -> JSONResponse:
        # teacher PIN in the body, never the URL or the log; approval never starts a cut
        try:
            pin = str((await request.json())["pin"])
        except Exception:
            return JSONResponse({"ok": False, "error": "send the teacher PIN"}, status_code=400)
        return act(agent.approve, job_id, pin, log_args=(job_id,))

    @app.post("/api/jog")
    def jog(dx: float = 0.0, dy: float = 0.0) -> JSONResponse:
        return act(agent.jog, dx, dy)

    @app.post("/api/move")
    def move(x: float, y: float) -> JSONResponse:
        return act(agent.move_to, x, y)

    @app.get("/api/thumb/{job_id:path}")
    def thumb(job_id: str) -> Response:
        t = agent.thumbnail(job_id)
        if t is None:
            raise HTTPException(404)
        return Response(t[0], media_type=t[1], headers={"Cache-Control": "max-age=300"})

    @app.get("/api/loaded.svg")
    def loaded_svg() -> Response:
        svg = agent.loaded_bed_svg()
        if svg is None:
            raise HTTPException(404)
        return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": "no-store"})

    @app.get("/api/archive")
    def archive(since: datetime | None = None, until: datetime | None = None) -> JSONResponse:
        try:
            return JSONResponse({"ok": True, "jobs": agent.archive(since, until)})
        except AgentError as e:
            return JSONResponse({"ok": False, "error": str(e)}, status_code=409)

    @app.post("/api/reorder/{job_id}")
    def reorder(job_id: str, to: int) -> JSONResponse:
        return act(agent.move_in_queue, job_id, to)

    @app.post("/api/requeue/{job_id:path}")
    def requeue(job_id: str, load: bool = False) -> JSONResponse:
        return act(agent.requeue, job_id, load)

    @app.post("/api/reset-controller")
    def reset_controller() -> JSONResponse:
        return act(agent.reset_controller)

    @app.post("/api/delete/{job_id:path}")
    def delete(job_id: str) -> JSONResponse:
        return act(agent.delete, job_id)

    @app.post("/api/load/{job_id}")
    def load(job_id: str) -> JSONResponse:
        return act(agent.load, job_id)

    @app.post("/api/editor-session")
    def editor_session() -> JSONResponse:
        # POST, so the kiosk header is required: other pages on this PC can't fetch the tokens
        log.info("kiosk: editor_session")
        try:
            session = agent.editor_session()
        except AgentError as e:
            log.info("kiosk: editor_session refused: %s", e)
            return JSONResponse({"ok": False, "error": str(e)}, status_code=409)
        return JSONResponse({"ok": True, "session": session}, headers={"Cache-Control": "no-store"})

    @app.post("/api/unload")
    def unload() -> JSONResponse:
        return act(agent.unload)

    @app.post("/api/refresh")
    def refresh() -> JSONResponse:
        return act(agent.manual_refresh)

    return app


def serve(agent: Agent, host: str, port: int) -> None:
    if not is_loopback(host):
        raise SystemExit(f"refusing to serve the kiosk on non-loopback address {host!r}")
    import uvicorn

    uvicorn.run(create_app(agent), host=host, port=port, log_level="warning")
