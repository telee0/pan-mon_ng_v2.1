"""
PAN Monitor NG — Multi-Firewall Telemetry Dashboard
File:    main.py
Purpose: FastAPI application server, WebSocket telemetry broadcaster, and firewall inventory API.
Version: 2.1.0 [Dec 9, 2026]
Author:  Terence Lee <telee.hk@gmail.com>

Quick Start:
    pip install -r requirements.txt
    uvicorn main:app --host 127.0.0.1 --port 8000
    # Optional custom config: PANMON_CONFIG=/path/to/custom.yaml uvicorn main:app --host 127.0.0.1 --port 8000
    # Open http://127.0.0.1:8000 (Pure JS mode) or http://127.0.0.1:8000/py (Python backend mode)
"""

import asyncio
from collections import deque
from contextlib import asynccontextmanager
import os
from pathlib import Path
import ssl
import urllib.parse
import urllib.request
import uuid
import yaml
from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.responses import Response
from starlette.types import Scope

from core.ai_analyzer import AIHealthAnalyzer
from core.pan_api import PanAPI

BASE_DIR = Path(__file__).resolve().parent
_env_cfg = os.getenv("PANMON_CONFIG", "").strip()
CONFIG_PATH = Path(_env_cfg).expanduser().resolve() if _env_cfg else (BASE_DIR / "config.yaml")

if not CONFIG_PATH.exists():
    raise FileNotFoundError(f"Configuration file not found: {CONFIG_PATH}")

with open(CONFIG_PATH, "r") as f:
    CONFIG = yaml.safe_load(f) or {}

POLL_INTERVAL = CONFIG.get("polling", {}).get("interval_seconds", 2)
HISTORY_LEN = CONFIG.get("polling", {}).get("history_window", 120)
ACTIVE_SLOTS = CONFIG.get("polling", {}).get("active_slots", 2)

clients: dict[str, PanAPI] = {}
analyzers: dict[str, AIHealthAnalyzer] = {}
history_buffers: dict[str, deque] = {}


def register_firewall(fw: dict):
    fw_id = fw["id"]
    clients[fw_id] = PanAPI(fw)
    analyzers[fw_id] = AIHealthAnalyzer(window=HISTORY_LEN)
    history_buffers[fw_id] = deque(maxlen=HISTORY_LEN)


for fw in CONFIG.get("firewalls", []):
    register_firewall(fw)


class NoCacheStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        return response


class FirewallCreateRequest(BaseModel):
    name: str
    hostname: str
    username: str = "admin"
    password: str = ""
    api_key: str = ""
    save_to_config: bool = True


class ConnectionManager:
    def __init__(self):
        self.active: list[WebSocket] = []

    async def connect(self, ws: WebSocket):
        await ws.accept()
        self.active.append(ws)

    def disconnect(self, ws: WebSocket):
        if ws in self.active:
            self.active.remove(ws)

    async def broadcast(self, message: dict):
        dead = []
        for ws in self.active:
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)


manager = ConnectionManager()


def _proxy_get_sync(url: str, timeout: float = 8.0) -> bytes:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, context=ctx, timeout=timeout) as resp:
        return resp.read()


async def poll_single_firewall(fw_id: str, api: PanAPI) -> dict:
    try:
        sample = await asyncio.to_thread(api.fetch_metrics)
    except Exception as e:
        sample = {
            "fw_id": fw_id,
            "name": api.name,
            "hostname": api.host,
            "status": "offline",
            "error": str(e),
        }

    # Skip mutating state if firewall was removed while fetch_metrics() was in flight
    if fw_id not in analyzers:
        return sample

    sample["ai"] = analyzers[fw_id].evaluate(sample)
    if sample["status"] == "online" and fw_id in history_buffers:
        history_buffers[fw_id].append(sample)
    return sample


async def polling_loop():
    while True:
        if clients:
            tasks = [poll_single_firewall(fw_id, api) for fw_id, api in list(clients.items())]
            results = await asyncio.gather(*tasks)
            valid_results = [r for r in results if r["fw_id"] in clients]
            if valid_results:
                await manager.broadcast({"type": "tick", "firewalls": valid_results})
        await asyncio.sleep(POLL_INTERVAL)


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(polling_loop())
    try:
        yield
    finally:
        task.cancel()


app = FastAPI(title="PAN Monitor NG", lifespan=lifespan)
app.mount("/static", NoCacheStaticFiles(directory=BASE_DIR / "static"), name="static")
if (BASE_DIR / "extension").exists():
    app.mount("/extension", NoCacheStaticFiles(directory=BASE_DIR / "extension"), name="extension")


@app.get("/")
async def index():
    return FileResponse(
        BASE_DIR / "static" / "index.html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.get("/py")
async def index_py():
    return FileResponse(
        BASE_DIR / "static" / "index.html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.get("/api/pan-proxy")
async def pan_proxy(url: str = Query(..., description="Target PAN-OS XML API URL")):
    """Stateless CORS & self-signed TLS pass-through for browser-JS mode at http://127.0.0.1:8000/."""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Invalid target URL")
    try:
        body = await asyncio.to_thread(_proxy_get_sync, url, 8.0)
        return Response(content=body, media_type="application/xml")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/config-seed")
async def get_config_seed():
    """Provides initial firewall inventory from config.yaml when browser localStorage is empty (e.g. Incognito)."""
    seeded_firewalls = []
    for fw_id, api in list(clients.items()):
        seeded_firewalls.append({
            "fw_id": fw_id,
            "name": api.name,
            "hostname": api.host,
            "api_key": api.api_key,
            "history": list(history_buffers.get(fw_id, [])),
        })
    return {
        "active_slots": ACTIVE_SLOTS,
        "firewalls": seeded_firewalls,
    }


@app.post("/api/firewalls")
async def add_firewall(req: FirewallCreateRequest):
    if not req.password.strip() and not req.api_key.strip():
        raise HTTPException(
            status_code=400,
            detail="Authentication required: provide either a Password or an API Key.",
        )

    fw_id = f"fw-{uuid.uuid4().hex[:6]}"
    fw_dict = {
        "id": fw_id,
        "name": req.name.strip(),
        "hostname": req.hostname.strip(),
        "username": req.username.strip() or "admin",
        "password": req.password,
        "api_key": req.api_key.strip(),
    }

    # Validate connectivity and credentials before registering or saving
    test_api = PanAPI(fw_dict)
    initial_sample = await asyncio.to_thread(test_api.fetch_metrics)
    if initial_sample.get("status") != "online":
        raise HTTPException(
            status_code=400,
            detail=f"Cannot connect to {fw_dict['hostname']}: {initial_sample.get('error', 'Authentication or connection failed')}",
        )

    clients[fw_id] = test_api
    analyzers[fw_id] = AIHealthAnalyzer(window=HISTORY_LEN)
    history_buffers[fw_id] = deque(maxlen=HISTORY_LEN)

    initial_sample["ai"] = analyzers[fw_id].evaluate(initial_sample)
    history_buffers[fw_id].append(initial_sample)

    if req.save_to_config:
        CONFIG.setdefault("firewalls", []).append(fw_dict)
        with open(CONFIG_PATH, "w") as f:
            yaml.safe_dump(CONFIG, f, sort_keys=False)

    await manager.broadcast({
        "type": "fw_added",
        "firewall": {
            "fw_id": fw_id,
            "name": fw_dict["name"],
            "hostname": fw_dict["hostname"],
            "initial_sample": initial_sample,
        },
    })
    return {"status": "ok", "fw_id": fw_id}


@app.delete("/api/firewalls/{fw_id}")
async def remove_firewall(fw_id: str):
    in_clients = fw_id in clients
    existing_fws = CONFIG.get("firewalls", [])
    in_config = any(fw.get("id") == fw_id for fw in existing_fws)

    if not in_clients and not in_config:
        raise HTTPException(status_code=404, detail=f"Firewall '{fw_id}' not found")

    clients.pop(fw_id, None)
    analyzers.pop(fw_id, None)
    history_buffers.pop(fw_id, None)

    CONFIG["firewalls"] = [fw for fw in existing_fws if fw.get("id") != fw_id]
    with open(CONFIG_PATH, "w") as f:
        yaml.safe_dump(CONFIG, f, sort_keys=False)

    await manager.broadcast({"type": "fw_removed", "fw_id": fw_id})
    return {"status": "ok", "fw_id": fw_id}


@app.post("/api/firewalls/{fw_id}/clear-sessions")
async def clear_firewall_sessions(fw_id: str):
    client = clients.get(fw_id)
    if not client:
        raise HTTPException(status_code=404, detail="Firewall not found")

    try:
        return await asyncio.to_thread(client.clear_all_sessions)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/firewalls/{fw_id}/export")
async def export_history(fw_id: str):
    if fw_id not in history_buffers or fw_id not in clients:
        raise HTTPException(status_code=404, detail="Firewall not found")
    return {"fw_id": fw_id, "name": clients[fw_id].name, "samples": list(history_buffers[fw_id])}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)
    init_payload = {
        "type": "init",
        "active_slots": ACTIVE_SLOTS,
        "firewalls": [
            {
                "fw_id": fw_id,
                "name": clients[fw_id].name,
                "hostname": clients[fw_id].host,
                "history": list(history_buffers.get(fw_id, [])),
            }
            for fw_id in list(clients.keys())
        ],
    }
    await ws.send_json(init_payload)

    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(ws)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "main:app",
        host="127.0.0.1",
        port=8000,
        reload=True,
        reload_excludes=[CONFIG_PATH.name],
    )