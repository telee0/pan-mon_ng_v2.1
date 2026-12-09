# PAN Monitor NG — Multi-Firewall Telemetry Dashboard
<br>File:    main.py
<br>Purpose: FastAPI application server, WebSocket telemetry broadcaster, and firewall inventory API.
<br>Version: 2.1.0 [Dec 9, 2026]
<br>Author:  Terence Lee <telee.hk@gmail.com>

Quick Start:
    <br>pip install -r requirements.txt
    <br>uvicorn main:app --host 127.0.0.1 --port 8000
    <br># Optional custom config: PANMON_CONFIG=/path/to/custom.yaml uvicorn main:app --host 127.0.0.1 --port 8000
    <br># Open http://127.0.0.1:8000 (Pure JS mode) or http://127.0.0.1:8000/py (Python backend mode)

---

3-way execution

1. Pure JS http://127.0.0.1:8000
2. JS + Python backend http://127.0.0.1:8000/py
3. Browser extension chrome://extensions or brave://extensions/
    - Developer mode
    - Load unpacked from the repo folder
    - Extension visible at the browser corner, click to run
