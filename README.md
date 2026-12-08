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

If you already interact with your local models through coding agents, IDEs, or APIs, you don't need a massive chat suite just to bump `num_ctx` to 32K, download a GGUF from Hugging Face, or free up your VRAM. **LlamaBarn** gives you a single, fast dashboard to manage your Ollama servers without touching a `Modelfile`.

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="The LlamaBarn dashboard: the models in memory on GPU Server with their GPU and RAM use, above the list of installed models" width="1280">
</p>

## Features

- **All Your Ollama Servers in One Place:** Add every machine on your LAN or VPN from the web UI—a short welcome wizard sets up the first one. Each server has a name and a color, shows whether it is online, and every pull, change, or delete names the server it acts on.
- **Live VRAM / RAM Monitor:** See loaded models in real time (`/api/ps`), inspect their GPU vs. CPU memory split, check remaining `keep_alive` timers, and unload models from VRAM in one click.
- **Visual Parameter Tuner (No Modelfiles):** Adjust `num_ctx`, `temperature`, `top_p`, `top_k`, `repeat_penalty`, `num_gpu`, and `system` prompts with sliders and save new variants directly via Ollama's native API. Each setting explains what it does, with VRAM warnings for `num_ctx` and `num_gpu`.
- **One-Click Presets:** Apply ready-to-use profiles (*Coding*, *Reasoning*, *Compact / Fast*) to any installed model in seconds.
- **Direct Model Pulls with Live Progress:** Download models from the Ollama library or Hugging Face (`hf.co/...`) with real-time progress bars, speed readout (MB/s), and instant cancellation.
- **Clean Inventory Management:** Search, sort, inspect quantization/parameter details, and delete unused weights to reclaim disk space.
- **Wake-on-LAN:** Switch on a sleeping GPU workstation from the dashboard and watch it come online.
- **Open in Chat:** Give a server the URL of your chat app (e.g., Open WebUI) and jump from any model, or a variant you just saved, straight into it.
- **Single Lightweight Container:** One Docker image serving both the FastAPI proxy and the static React UI—saved servers live in a small JSON file, zero external databases required.

<p align="center">
  <img src="docs/screenshots/tuner.png" alt="The tuner for qwen3:32b with the Coding preset applied: context length with a VRAM warning, the temperature and top P sliders, and the name of the variant to save" width="480">
</p>

<p align="center">
  <img src="docs/screenshots/pull.png" alt="A pull of qwen3:14b to GPU Server at 14 percent: 560 MB of 4.0 GB at 79.4 MB/s, about 43 seconds left" width="608">
</p>

## What LlamaBarn is NOT

To keep the tool fast, focused, and easy to maintain, LlamaBarn intentionally excludes:

- **No chat interface:** It is not a replacement for Open WebUI or similar chat frontends.
- **No multi-user auth or database:** Built for personal workstations, LANs, and private homelabs (reach it over a VPN like WireGuard/Tailscale if you need remote access; see [Security](#security)).
- **No arbitrary client-side endpoints:** Model requests name a saved server by its id; the browser never hands LlamaBarn a URL to forward them to.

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

3. Open `http://localhost:11450` in your browser. With no server saved yet, a short wizard asks for the first one: a name, its URL (e.g. `http://192.168.1.50:11434`), a color, and optionally a chat URL and Wake-on-LAN details. **Test Connection** checks it before you save.

<p align="center">
  <img src="docs/screenshots/welcome.png" alt="The welcome wizard: a server named GPU Server at http://192.168.1.50:11434 after a successful connection test, the accent colors, the chat URL, and the collapsed Wake-on-LAN settings" width="420">
</p>

Add more servers later from the server menu at the top (**Add Connection**), where each one can also be edited or removed. They are saved in `./data/connections.json`, which the compose file mounts, so they survive rebuilds and upgrades.

<p align="center">
  <img src="docs/screenshots/servers.png" alt="The server menu: GPU Server and Laptop online, Workstation offline with a Wake Server button, and Add Connection" width="649">
</p>

**Ollama on the same machine as Docker?** Use `http://host.docker.internal:11434` (the wizard offers it). On Linux, start Ollama with `OLLAMA_HOST=0.0.0.0` so it accepts connections from the container.

As in v1, you can also add the first server from the environment; it is used only while no server is saved:

```bash
OLLAMA_URL=http://192.168.1.50:11434 docker compose up -d
```

### Upgrading from v1

Run `git pull` and `docker compose up -d` as usual; the image is rebuilt. v1.1 keeps its servers in `./data`, created on the first start. The compose file no longer sets `OLLAMA_URL` by default, so that first start shows the welcome wizard, which offers v1's default, `http://host.docker.internal:11434`, in one click. If you set `OLLAMA_URL` yourself, that server is added for you instead.

### `docker-compose.yml` Reference

```yaml
services:
  llamabarn:
    build: .
    pull_policy: build
    container_name: llamabarn
    ports:
      - "11450:11450"
    environment:
      # Optional: a first server to add while ./data/connections.json has none.
      # Leave them empty to add every server from the web UI.
      - OLLAMA_URL=${OLLAMA_URL:-}
      - CHAT_URL=${CHAT_URL:-}
    volumes:
      # The saved servers (connections.json), kept across rebuilds and upgrades.
      - ./data:/data
    extra_hosts:
      - "host.docker.internal:host-gateway"
    # Wake-on-LAN sends a broadcast, which doesn't leave Docker's default bridge
    # network. To wake machines, on a Linux host, uncomment the next line and
    # remove "ports:" above: LlamaBarn then shares the host's network, listens
    # on its port 11450, and reaches an Ollama on the same machine at
    # http://localhost:11434.
    # network_mode: host
    restart: unless-stopped
```

## Configuration

| Variable | Default | Description |
| :--- | :--- | :--- |
| `OLLAMA_URL` | *(empty)* | Optional. A first server to add when none is saved, named after its host (`Local Ollama` for this machine). If the list is empty again at a later start, it is added again: unset it to get the welcome wizard back. |
| `CHAT_URL` | *(empty)* | Optional. The chat URL of that first server, with `{model}` where the model name goes, e.g. `http://192.168.1.50:3000/?models={model}`. |
| `DATA_DIR` | `/data` in the image, `./data` in a checkout | Folder of `connections.json`, the saved servers. |
| `PORT` | `11450` | Port exposed by the LlamaBarn web server. |

Everything else (servers, colors, chat URLs, Wake-on-LAN details) is set up in the web UI. `connections.json` is plain JSON: back it up with the rest of your files, or edit it while LlamaBarn is stopped.

## Wake-on-LAN

LlamaBarn can switch on a machine that is asleep or off, so a GPU workstation doesn't have to run all day:

1. Enable Wake-on-LAN in the machine's BIOS/UEFI and on its network adapter.
2. In LlamaBarn, edit the server and open **Wake-on-LAN (Optional)**: enter its MAC address (`AA:BB:CC:DD:EE:FF`) and, if needed, your network's broadcast address (e.g. `192.168.1.255`; `255.255.255.255` by default).
3. When the server is offline, **Wake Server** (on its page or in the server menu) sends the magic packet (UDP, port 9), then checks every 3 seconds for up to a minute.

<p align="center">
  <img src="docs/screenshots/wake.png" alt="Waking up Workstation: a Wake-on-LAN packet sent to AA:BB:CC:DD:EE:FF, a check every 3 seconds, 7 of 60 seconds gone, and Stop waiting" width="816">
</p>

The packet is a broadcast, so LlamaBarn has to be on the same network as the machine. Docker's default bridge network keeps broadcasts inside: on a Linux host, uncomment `network_mode: host` in `docker-compose.yml` and remove `ports:` (LlamaBarn then listens on the host's port 11450). Broadcasts don't cross routers or most VPNs either.

## Security

LlamaBarn has no accounts or login. Run it on your LAN or a private VPN (WireGuard, Tailscale) only, **never exposed to the public Internet**: anyone who can open it can

- pull, change, and delete models on every saved server;
- add servers, which makes the LlamaBarn host connect to any address they enter, including other services on your network;
- send Wake-on-LAN packets.

Don't forward port 11450 on your router. Note that a server URL with a user name and password (`http://user:pass@host:11434`) is stored as typed in `connections.json`.

## Local Development

### Backend (FastAPI)

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
OLLAMA_URL=http://localhost:11434 uvicorn app.main:app --reload --port 11450
```

Saved servers go to `./data` in the repository unless `DATA_DIR` says otherwise.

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

Run tests and lint:

```bash
npm test
npm run lint
```

## Tech Stack

- **Backend:** Python 3.12, FastAPI, `httpx` (async + SSE streaming), Uvicorn
- **Frontend:** React, TypeScript, Vite, Tailwind CSS (tests: Vitest, Testing Library)
- **Storage:** One JSON file (`connections.json`), no database
- **Deployment:** Multi-stage Docker build (`python:3.12-slim`)

## License

GNU Affero General Public License v3.0 (AGPL-3.0) — see [LICENSE](LICENSE) for details.