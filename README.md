<p align="center">
  <img src="assets/logo.png" alt="LlamaBarn Logo" width="220" height="220" />
</p>

<h1 align="center">LlamaBarn</h1>

<p align="center">
  <strong>A lightweight, self-hosted control panel to pull, tune, and manage your local Ollama models — no Modelfiles, no chat bloat.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0"></a>
  <a href="Dockerfile"><img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white" alt="Docker Ready"></a>
</p>

---

If you already interact with your local models through coding agents, IDEs, or APIs, you don't need a massive chat suite just to bump `num_ctx` to 32K, download a GGUF from Hugging Face, or free up your VRAM. **LlamaBarn** gives you a single, fast dashboard to manage your Ollama instance without touching a `Modelfile`.

<!-- TODO: Replace with a screenshot or short GIF of the dashboard once v1 is running -->
<!-- ![LlamaBarn Dashboard](docs/screenshot.png) -->

## Features

- **Live VRAM / RAM Monitor:** See loaded models in real time (`/api/ps`), inspect their GPU vs. CPU memory split, check remaining `keep_alive` timers, and unload models from VRAM in one click.
- **Visual Parameter Tuner (No Modelfiles):** Adjust `num_ctx`, `temperature`, `top_p`, `top_k`, `repeat_penalty`, `num_gpu`, and `system` prompts with sliders and save new variants directly via Ollama's native API.
- **One-Click Presets:** Apply ready-to-use profiles (*Coding*, *Reasoning*, *Compact / Fast*) to any installed model in seconds.
- **Direct Model Pulls with Live Progress:** Download models from the Ollama library or Hugging Face (`hf.co/...`) with real-time progress bars, speed readout (MB/s), and instant cancellation.
- **Clean Inventory Management:** Search, sort, inspect quantization/parameter details, and delete unused weights to reclaim disk space.
- **Single Lightweight Container:** One Docker image serving both the FastAPI proxy and the static React UI—zero external databases required.

## What LlamaBarn is NOT

To keep the tool fast, focused, and easy to maintain, LlamaBarn intentionally excludes:

- **No chat interface:** It is not a replacement for Open WebUI or similar chat frontends.
- **No multi-user auth or database:** Built for personal workstations, LANs, and private homelabs (put it behind a reverse proxy or VPN like WireGuard/Tailscale if you need remote access).
- **No arbitrary client-side endpoints:** The target Ollama host is locked on the server via `OLLAMA_URL` to prevent SSRF.

## Quick Start (Docker Compose)

1. Clone the repository:
   ```bash
   git clone https://github.com/antoniocab/llamabarn.git
   cd llamabarn
   ```

2. Start the container:
   ```bash
   docker compose up -d --build
   ```

3. Open `http://localhost:11450` in your browser.

If your Ollama server runs on another machine in your LAN, pass its address via environment variable:

```bash
OLLAMA_URL=http://192.168.1.50:11434 docker compose up -d
```

### `docker-compose.yml` Reference

```yaml
services:
  llamabarn:
    build: .
    container_name: llamabarn
    ports:
      - "11450:11450"
    environment:
      - OLLAMA_URL=${OLLAMA_URL:-http://host.docker.internal:11434}
    extra_hosts:
      - "host.docker.internal:host-gateway"
    restart: unless-stopped
```

## Configuration

| Variable | Default | Description |
| :--- | :--- | :--- |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Base URL of your target Ollama instance. |
| `PORT` | `11450` | Port exposed by the LlamaBarn web server. |

## Local Development

### Backend (FastAPI)

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
OLLAMA_URL=http://localhost:11434 uvicorn app.main:app --reload --port 11450
```

Run tests:

```bash
pytest
```

### Frontend (React + Vite + TypeScript)

```bash
cd frontend
npm install
npm run dev
```

## Tech Stack

- **Backend:** Python 3.12, FastAPI, `httpx` (async + SSE streaming), Uvicorn
- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Deployment:** Multi-stage Docker build (`python:3.12-slim`)

## License

GNU Affero General Public License v3.0 (AGPL-3.0) — see [LICENSE](LICENSE) for details.