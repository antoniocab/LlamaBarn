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
  <img src="docs/screenshots/dashboard.png" alt="The LlamaBarn dashboard for GPU Server: 22.8 of its 24 GB of VRAM in use, marked as nearly full, and 1.6 of its 64 GB of RAM; the models in memory with their GPU and RAM use, one of them pinned in VRAM, above the installed models with the speed of their last benchmark" width="1280">
</p>

## Features

- **Optional shared password:** Protect the dashboard and API with the browser's built-in login prompt. See [Security](#security).

- **All Your Ollama Servers in One Place:** Add every machine on your LAN or VPN from the web UI—a short welcome wizard sets up the first one. Each server has a name and a color, shows whether it is online, and every pull, change, or delete names the server it acts on.
- **Fleet Overview:** *All servers*, at the top of the server menu, shows every server side by side: whether it is online, its Ollama version, the models it has in memory with their GPU / RAM split and an **Unload** button, how many models it has, and the disk they take. A server that doesn't answer says why, with **Retry** and, if it has a MAC address, **Wake Server**. **Open** goes to its full page.
- **Live VRAM / RAM Monitor:** See loaded models in real time (`/api/ps`), inspect their GPU vs. CPU memory split, check remaining `keep_alive` timers, and unload models from VRAM in one click. **Pin in VRAM** keeps a loaded model in memory until you unload it (`keep_alive: -1`). Give a server its VRAM and RAM (optional) to see the memory in use against them, here and in the fleet overview, marked when it is nearly full or past it.
- **Load Ahead of Time:** Put a model in memory before you need it, for 5 minutes, 30 minutes, an hour, or until you unload it, so the first request doesn't wait for it to load.
- **One-Click Benchmark:** Measure a model's generation speed (tok/s), prompt processing speed, and load time with a short fixed prompt. The last result of each model is kept per server and shows as a badge in the model list.
- **Visual Parameter Tuner (No Modelfiles):** Adjust `num_ctx`, `temperature`, `top_p`, `top_k`, `min_p`, `repeat_penalty`, `num_gpu`, and `system` prompts with sliders and save new variants directly via Ollama's native API. Each setting explains what it does, with VRAM warnings for `num_ctx` and `num_gpu`. Clear the system prompt to save a variant without one; replacing a model that is loaded unloads it, so its next use gets the new settings.
- **Memory Estimate as You Tune:** The tuner shows how many layers the model has next to `num_gpu`, and under `num_ctx` a live estimate of the memory its KV cache takes at that context length (FP16), added to the model's size on disk. It is approximate: Ollama also needs some working buffers. With the server's VRAM and RAM set, it also says whether that fits in the VRAM, goes past it so Ollama moves layers to system RAM (slower), or is more than VRAM and RAM together. With `num_gpu` at 0, only the RAM counts.
- **Presets, Built-in and Your Own:** Apply ready-to-use profiles (*Coding*, *Reasoning*, *Compact / Fast*) to any installed model in seconds, or save the tuner's current settings and system prompt as a preset of your own, with a name and an optional description. Saved presets work for every model on every server, and can be deleted; the built-in ones stay.
- **Modelfile & Template, Read-Only:** The tuner shows the Modelfile and the prompt template Ollama keeps for the model, each with a **Copy** button—also when LlamaBarn is opened over plain HTTP on your network.
- **Duplicate a Model:** Save a model under a second name, for instance to tune the copy and keep the original as it is. Ollama only adds a name that points at the same files, so it is instant and takes no extra disk space.
- **Direct Model Pulls with Live Progress:** Download models from the Ollama library or Hugging Face (`hf.co/...`) with real-time progress bars, speed readout (MB/s), and instant cancellation.
- **Hugging Face Search:** Find GGUF repositories by name from the pull dialog, sorted by downloads, then pull one of their quantizations (Q4_K_M, Q8_0…) in one click. Each is listed with its size.
- **Clean Inventory Management:** Search, sort, inspect quantization/parameter details, and delete unused weights to reclaim disk space. The list refreshes itself every 30 seconds while the page is open, so models pulled or removed by other apps show up.
- **Guided or Expert:** Guided mode explains each setting with everyday examples and *Learn more* sections; expert mode hides the explanations for a denser view. See [Guided and expert mode](#guided-and-expert-mode).
- **English and Spanish:** The interface follows your browser's language, and switches from the top bar. A new language is one JSON file; see [Languages](#languages).
- **Wake-on-LAN:** Switch on a sleeping GPU workstation from the dashboard and watch it come online.
- **Open in Chat:** Give a server the URL of your chat app (e.g., Open WebUI) and jump from any model, or a variant you just saved, straight into it.
- **Import / Export:** Move your list of servers to another LlamaBarn, or keep a copy, as one JSON file.
- **Command Palette:** Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac), or the search button in the top bar, to switch servers, open the fleet overview, pull a model, add a server, refresh, turn expert mode on or off, change the language, or open the tuner of any model installed on the server shown—all from the keyboard.
- **Single Lightweight Container:** One Docker image serving both the FastAPI proxy and the static React UI—saved servers, benchmarks and presets live in small JSON files, zero external databases required.

<p align="center">
  <img src="docs/screenshots/fleet.png" alt="All servers: GPU Server and Laptop online, each with its memory in use against the VRAM and RAM set for it (22.8 of GPU Server's 24 GB of VRAM, marked as nearly full) and the models it has in memory, their share on the GPU and an Unload button, and Workstation offline (connection refused) with Wake Server and Retry" width="1280">
</p>

<p align="center">
  <img src="docs/screenshots/tuner.png" alt="The tuner for qwen3:32b with the Coding preset applied: the built-in presets and two saved ones, a 32K context with its VRAM warning, and the estimated memory: 18.8 GB on disk plus 8.0 GB of KV cache, 26.8 GB, more than the 24 GB of VRAM on GPU Server, so Ollama will move layers to system RAM" width="380">
  <img src="docs/screenshots/modelfile.png" alt="The Modelfile and the prompt template of qwen3:32b in the tuner, read-only, each with a Copy button" width="380">
</p>

<p align="center">
  <img src="docs/screenshots/huggingface.png" alt="The pull dialog after a Hugging Face search for qwen3 8b: the quantizations of unsloth/Qwen3-8B-GGUF with their sizes, Q4_K_M marked Balanced, each with a Pull button" width="456">
</p>

<p align="center">
  <img src="docs/screenshots/pull.png" alt="A pull of hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M to GPU Server at 10 percent: 490 MB of 4.7 GB at 82.1 MB/s, about 52 seconds left" width="608">
</p>

<p align="center">
  <img src="docs/screenshots/benchmark.png" alt="The last benchmark of qwen3:32b on GPU Server: 38.6 tok/s generating, 612 tok/s reading the prompt, and a 21 ms load time, as it was already in memory" width="358">
  <img src="docs/screenshots/palette.png" alt="The command palette: the servers with their status, actions such as pulling a model or switching to Spanish, and the models on GPU Server" width="402">
</p>

## What's New in v1.2.3

- **Local access by default.** Docker Compose now publishes the dashboard on `127.0.0.1`. You can still manage Ollama servers across your LAN or VPN. To open the dashboard from other devices, see [Upgrading from v1.2.2](#upgrading-from-v122).
- **Optional password.** Set `LLAMABARN_PASSWORD` to protect the dashboard and API with the browser's login prompt. Sign in as `admin` over HTTPS or an encrypted VPN. Leave the password unset to keep using your existing network access controls.
- **Private credentials.** API responses and exports omit usernames and passwords embedded in URLs. Editing a server keeps its credentials when the URL stays the same. Re-enter credentials after importing an export.
- **Browser protections.** LlamaBarn blocks cross-origin browser requests that change data and prevents other pages from embedding the dashboard.

## What's New in v1.2.2

Fixes, with no change to how LlamaBarn looks:

- **Private server list:** `connections.json` and its `.bak` are now readable only by the user LlamaBarn runs as (mode 0600), since a server URL can hold a user and password. If Docker created `./data`, that is the container's user (uid 10001): read the file from the host with `sudo`, or use **Export**.
- **Downloads:** the progress stream is read the same whether its lines end in `\n`, `\r\n` or `\r`, and progress that can't be read stops the download with a clear error.
- **Memory in use:** marked as past a server's memory only when the number shown is (`8.0 / 8 GB` is nearly full, not over), and the RAM in use never shows below zero.
- **Model names as Ollama compares them:** the *In memory* badge, and unloading a model before deleting it, find `Qwen3:8B` as `qwen3:8b` and `llama3` as `llama3:latest`.
- **Fleet overview:** a server that fails to answer one read keeps its last models on screen instead of an error.
- **CPU only in the tuner:** with GPU layers at 0, the memory estimate compares the model with the server's RAM alone.

## What's New in v1.2.1

- **VRAM and RAM per server:** two optional fields for each saved server, the GB of VRAM and of RAM it has. *In memory* and the fleet overview show the memory in use against them (`GPU 21.9 / 24 GB`), marked when it is nearly full or past it, and the tuner's memory estimate says whether a context fits in the VRAM, spills into system RAM (slower), or is more than the server has. These warnings show in expert mode too. With unified memory (Apple Silicon, APUs), fill in only one of the two, so the same memory isn't counted twice; on Apple Silicon, VRAM, since Ollama reports the models it runs on the GPU as in VRAM.
- **Sizes in binary GB:** LlamaBarn now counts 1 GB as 1024³ bytes, like `nvidia-smi` and the VRAM and RAM a machine comes with. The memory in use, the estimates and the memory you set compare exactly, so enter the number on the box: `24` for a 24 GB graphics card, and a card 95 % full reads `22.8 / 24 GB`, nearly full, not past it. The Ollama CLI and Hugging Face count 10⁹ bytes to the GB, so their sizes are about 7 % larger: a model `ollama list` shows as 5.2 GB appears here as 4.8 GB.

## What's New in v1.2.0

**Easier to follow**

- **English and Spanish:** the interface follows the browser's language and switches from the top bar; a new language is one JSON file. See [Languages](#languages).
- **Guided and expert mode:** every setting explained with typical values and *Learn more* sections, or a denser view without them; warnings always show. See [Guided and expert mode](#guided-and-expert-mode).

**Speed and memory**

- **Benchmark:** generation speed (tok/s), prompt processing speed and load time of a model, with the last result kept per server.
- **Memory estimate:** the model's layers next to `num_gpu`, and the memory the KV cache takes at the context length chosen.
- **Load ahead and pin:** put a model in memory before it is needed, or keep it there until you unload it.

**Models**

- **Hugging Face search:** find GGUF repositories from the pull dialog and pull one of their quantizations in one click.
- **Your own presets:** save the tuner's settings and system prompt as presets, next to the built-in ones, for any model on any server.
- **Modelfile & Template:** read and copy what Ollama keeps for a model, from the tuner.
- **Duplicate:** a model under a second name, instantly and without extra disk space.

**Servers and navigation**

- **Fleet overview:** every server at a glance: memory, models, disk, and why one is offline.
- **Command palette:** <kbd>Ctrl</kbd>+<kbd>K</kbd> / <kbd>⌘</kbd>+<kbd>K</kbd> for servers, actions and models.
- **Import / export:** the list of servers as one JSON file, to move or keep.

## What LlamaBarn is NOT

To keep the tool fast, focused, and easy to maintain, LlamaBarn intentionally excludes:

- **No chat interface:** It is not a replacement for Open WebUI or similar chat frontends.
- **No multi-user auth or database:** Built for personal workstations, LANs, and private homelabs (reach it over a VPN like WireGuard/Tailscale if you need remote access; see [Security](#security)).
- **No arbitrary client-side endpoints:** Model requests name a saved server by its id; the browser never hands LlamaBarn a URL to forward them to.

## Quick Start (Docker Compose)

**Using several Ollama servers?** You can keep the dashboard local and connect to all of them. Before sharing the dashboard with other devices, [set a password and secure the network connections](#security).

**Upgrading or using a LAN?** Compose now publishes the dashboard on the Docker host's loopback address by default. To access it from other trusted devices, put `LLAMABARN_BIND_IP=192.168.1.50` in the project's `.env` file, replacing the example with the Docker host's own LAN or VPN IPv4 address. Recreate the container with `docker compose up -d --build`. This setting does not affect which Ollama servers the dashboard can reach.

1. Clone the repository:
   ```bash
   git clone https://github.com/antoniocab/llamabarn.git
   cd llamabarn
   ```

2. Start the container:
   ```bash
   docker compose up -d --build
   ```

3. Open `http://localhost:11450` in your browser. With no server saved yet, a short wizard asks for the first one: a name, its URL (e.g. `http://192.168.1.50:11434`), a color, and optionally a chat URL, the GB of VRAM and RAM the machine has, and Wake-on-LAN details. **Test Connection** checks it before you save.

<p align="center">
  <img src="docs/screenshots/welcome.png" alt="The welcome wizard: a server named GPU Server at http://192.168.1.50:11434 after a successful connection test, the accent colors, the chat URL, 24 GB of VRAM and 64 GB of RAM, the collapsed Wake-on-LAN settings, and a link to import the servers of another LlamaBarn" width="420">
</p>

Add more servers later from the server menu at the top (**Add Connection**), where each one can also be edited or removed. They are saved in `./data/connections.json`, which the compose file mounts, so they survive rebuilds and upgrades.

The same menu has **Export**, which downloads every saved server as a JSON file without URL usernames or passwords, and **Import…**, which adds the servers of such a file. Servers already saved (same URL or same name) and entries that aren't valid are skipped, and LlamaBarn lists which ones and why. Moving to a new machine? The welcome wizard can import the file too. A copy of `connections.json` works as well.

<p align="center">
  <img src="docs/screenshots/servers.png" alt="The server menu: All servers at the top, then GPU Server (the current one) and Laptop online, Workstation offline with a Wake Server button, and Add Connection, Import… and Export" width="649">
</p>

**Ollama on the same machine as Docker?** Use `http://host.docker.internal:11434` (the wizard offers it). On Linux, start Ollama with `OLLAMA_HOST=0.0.0.0` so it accepts connections from the container.

As in v1, you can also add the first server from the environment; it is used only while no server is saved:

```bash
OLLAMA_URL=http://192.168.1.50:11434 docker compose up -d
```

### Upgrading from v1

Run `git pull` and `docker compose up -d` as usual; the image is rebuilt. v1.1 keeps its servers in `./data`, created on the first start. The compose file no longer sets `OLLAMA_URL` by default, so that first start shows the welcome wizard, which offers v1's default, `http://host.docker.internal:11434`, in one click. If you set `OLLAMA_URL` yourself, that server is added for you instead.

### Upgrading from v1.1

Run `git pull` and `docker compose up -d`. Saved servers and settings carry over unchanged. The interface now starts in your browser's language (English or Spanish). With `network_mode: host`, where `host.docker.internal` doesn't exist, the wizard now offers `http://localhost:11434` for an Ollama on the same machine. Benchmark results are saved next to the servers, in `./data/benchmarks.json`, created by the first benchmark, and presets you save go to `./data/presets.json`, created with the first one.

### Upgrading from v1.2.0

Run `git pull` and `docker compose up -d`. Saved servers carry over: a `connections.json` from an earlier version loads as it is, with no VRAM or RAM set until you edit a server, and an export from an earlier LlamaBarn imports the same way.

### Upgrading from v1.2.1

Run `git pull` and `docker compose up -d`. On startup LlamaBarn attempts to restrict existing connections files and backups to the owner. Check the logs for permission warnings.

### Upgrading from v1.2.2

If you access the dashboard remotely, set `LLAMABARN_BIND_IP` in `.env` to the Docker host's LAN or VPN address before upgrading. Review [Security](#security), then run `git pull` and `docker compose up -d --build`. Saved connections and their credentials carry over. Keep older exports private because they can contain passwords.

### `docker-compose.yml` Reference

```yaml
services:
  llamabarn:
    build: .
    pull_policy: build
    container_name: llamabarn
    ports:
      - "${LLAMABARN_BIND_IP:-127.0.0.1}:11450:11450"
    environment:
      # Optional: a first server to add while ./data/connections.json has none.
      # Leave them empty to add every server from the web UI.
      - OLLAMA_URL=${OLLAMA_URL:-}
      - CHAT_URL=${CHAT_URL:-}
      # Set a strong password in .env to require HTTP Basic login as admin.
      - LLAMABARN_PASSWORD=${LLAMABARN_PASSWORD:-}
    volumes:
      # LlamaBarn's files, kept across rebuilds and upgrades: the saved servers
      # (connections.json), the last benchmarks (benchmarks.json) and the presets
      # you saved (presets.json).
      - ./data:/data
    extra_hosts:
      - "host.docker.internal:host-gateway"
    # Wake-on-LAN sends a broadcast, which doesn't leave Docker's default bridge
    # network. To wake machines, on a Linux host, uncomment the next line and
    # remove "ports:" above. Host networking bypasses the port binding.
    # Also add LLAMABARN_HOST=127.0.0.1 under environment to keep access local.
    # network_mode: host
    restart: unless-stopped
```

## Configuration

| Variable | Default | Description |
| :--- | :--- | :--- |
| `LLAMABARN_PASSWORD` | *(empty)* | Set a strong, unique password to enable HTTP Basic authentication for the shared `admin` user. Empty disables authentication. |
| `LLAMABARN_BIND_IP` | `127.0.0.1` | Host address for the published Compose port in bridge mode. |
| `LLAMABARN_HOST` | `0.0.0.0` in the image, `127.0.0.1` with `python -m app` | Address the LlamaBarn server listens on (useful when running `python -m app` directly or using `network_mode: host` for Wake-on-LAN), whereas `LLAMABARN_BIND_IP` sets the host IP for the published Compose port in bridge mode. |
| `OLLAMA_URL` | *(empty)* | Optional. A first server to add when none is saved, named after its host (`Local Ollama` for this machine). If the list is empty again at a later start, it is added again: unset it to get the welcome wizard back. |
| `CHAT_URL` | *(empty)* | Optional. The chat URL of that first server, with `{model}` where the model name goes, e.g. `http://192.168.1.50:3000/?models={model}`. |
| `DATA_DIR` | `/data` in the image, `./data` in a checkout | Folder of `connections.json`, the saved servers, `benchmarks.json`, the last benchmark of each model, and `presets.json`, the presets you saved. |
| `PORT` | `11450` | Port exposed by the LlamaBarn web server. |

Everything else (servers, colors, chat URLs, VRAM and RAM, Wake-on-LAN details, presets) is set up in the web UI. `connections.json` and `presets.json` are plain JSON: back them up with the rest of your files, or edit them while LlamaBarn is stopped. If LlamaBarn can't use one of them, or some of its entries, it keeps the original as `connections.json.bak` or `presets.json.bak` and says so in its log. `benchmarks.json` only keeps results, and LlamaBarn makes a new one if it is deleted. Removing a server removes its benchmarks, and deleting a model, saving over it from the tuner, or duplicating another model onto its name removes the model's.

## Wake-on-LAN

LlamaBarn can switch on a machine that is asleep or off, so a GPU workstation doesn't have to run all day:

1. Enable Wake-on-LAN in the machine's BIOS/UEFI and on its network adapter.
2. In LlamaBarn, edit the server and open **Wake-on-LAN (Optional)**: enter its MAC address (`AA:BB:CC:DD:EE:FF`) and, if needed, your network's broadcast address (e.g. `192.168.1.255`; `255.255.255.255` by default).
3. When the server is offline, **Wake Server** (on its page or in the server menu) sends the magic packet (UDP, port 9), then checks every 3 seconds for up to a minute.

<p align="center">
  <img src="docs/screenshots/wake.png" alt="Waking up Workstation: a Wake-on-LAN packet sent to AA:BB:CC:DD:EE:FF, a check every 3 seconds, 7 of 60 seconds gone, and Stop waiting" width="816">
</p>

The packet is a broadcast, so LlamaBarn has to be on the same network as the machine. Docker's default bridge network keeps broadcasts inside: on a Linux host, uncomment `network_mode: host` in `docker-compose.yml` and remove `ports:`. Set `LLAMABARN_HOST=127.0.0.1` in the container environment to keep the dashboard local because host mode bypasses port publishing. Broadcasts don't cross routers or most VPNs either.

## Guided and expert mode

LlamaBarn starts in guided mode. Each setting in the tuner says what it does and which values are typical, and has a *Learn more* section that explains it with everyday examples: what the context length holds, how temperature, Top P, Top K and Min P pick the next word, when a repeat penalty helps, what GPU layers do, and what a system prompt is for. The memory monitor explains the GPU / RAM split, `keep_alive` and pinning, the model list explains quantization (Q4_K_M vs. Q8_0), a benchmark says what each speed measures, the pull dialog explains tags and `hf.co/` names and which quantization to start with, and the fleet overview, the Duplicate dialog, the preset form, the Modelfile viewer and the command palette say what they do.

Turn on **Expert mode** in the top bar to hide those explanations, the *Learn more* sections and the secondary hints. Warnings and errors always show: a value or name that can't be used, a server already saved, a variant that replaces a model, a context longer than the one the model was trained on, or one that takes more memory than the VRAM set for the server, or than its VRAM and RAM together. The choice is remembered in the browser.

## Languages

The interface is in English and Spanish. It starts in the language chosen before in that browser; the first time, it follows the browser's preferred languages (any variant of Spanish gives Spanish) and falls back to English. Change it from the top bar, or from the welcome screen.

Numbers, sizes, dates and times are written the language's way (`5,2 GB` and `hace 3 horas` in Spanish). The API itself answers in English: its errors carry a `code` and `params` as well, which the interface turns into the reader's language.

### Adding a language

1. Copy `frontend/src/locales/en.json` to a file named after the language's code, such as `fr.json` or `pt.json`.
2. Translate the values, never the keys. Set `language.name` to the language's name in that language (`Français`), as the language menu shows it.
3. Keep every `{placeholder}` as it is; you can move it within the sentence. Messages that depend on a number are objects such as `{"one": "…", "other": "…"}`: give the forms your language uses (`zero`, `one`, `two`, `few`, `many`, `other`, as in [`Intl.PluralRules`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)), always including `other`. The form is chosen by `count`.
4. Run `npm test` in `frontend/`: it checks that the new file has the same keys and placeholders as English. A message left out shows in English.
5. Rebuild (`docker compose up -d --build`). The new language appears in the menu, and browsers that prefer it start in it.

Nothing else has to change. Keep technical terms people search for as they are, such as VRAM, GPU, RAM, Ollama, Wake-on-LAN, and the Top P / Top K / Min P setting names.

## API

The REST API behind the interface is documented at `http://localhost:11450/api/docs`. Requests for models name a saved server with `?connection_id=…`. Some endpoints worth knowing for scripts:

- `POST /api/load?connection_id=…` with `{"model": "qwen3:8b", "keep_alive": "30m"}` loads a model into memory now. `keep_alive` is a duration (`"5m"`, the default, `"30m"`, `"1h"`), a number of seconds, or `-1` to keep it until it is unloaded. Loading a large model from disk can take minutes, so the request waits for up to five. Embedding models are loaded too.
- `POST /api/unload?connection_id=…` with `{"model": "qwen3:8b"}` frees its memory.
- `POST /api/models/tune?connection_id=…` saves a variant with new `parameters` (including `min_p`). Leave `system` out to keep the model's system prompt, or send `"system": ""` to save the variant without one.
- `POST /api/models/benchmark?connection_id=…` with `{"model": "qwen3:8b"}` generates 64 tokens from a short fixed prompt at temperature 0, saves the result and answers with it: `gen_tok_s`, `prompt_tok_s`, `load_ms`, `eval_count`, `total_ms` and `measured_at` (UTC). The model is loaded first if it wasn't, so the request waits for up to three minutes; a model already in memory keeps the time it had left, and a pinned one stays pinned. One benchmark runs at a time on each server: while one runs, another request for the same server answers 409 (`benchmark_busy`). `GET /api/benchmarks?connection_id=…` lists the last result of each model, without asking Ollama.
- `GET /api/huggingface/search?q=qwen3+8b&limit=10` finds GGUF repositories on Hugging Face, most downloaded first. `GET /api/huggingface/files?repo=unsloth/Qwen3-8B-GGUF` lists a repository's GGUF files, a model split in parts counting as one, each with its quantization, its size, and the name to pull (`hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M`).
- `POST /api/models/show?connection_id=…` with `{"model": "qwen3:8b"}` answers with the model's details, its `modelfile` and its prompt `template` included.
- `POST /api/models/copy?connection_id=…` with `{"source": "qwen3:8b", "destination": "qwen3:8b-copy"}` saves a model under a second name (Ollama's `/api/copy`). A model that already has that name is replaced; the model's own name is refused.
- `GET /api/presets` lists the presets you saved. `POST /api/presets` with `{"name": "Long context", "description": "For big repos", "parameters": {"num_ctx": 32768, "temperature": 0.6}, "system": null}` saves one, `PUT /api/presets/{id}` changes it, and `DELETE /api/presets/{id}` removes it. Names are unique, ignoring case; `system: null` leaves the model's system prompt as it is.
- `POST /api/connections` and `PUT /api/connections/{id}` take `vram_gb` and `ram_gb`, optional: a number of GB (1 GB = 1024³ bytes) from 0.1 to 4096, kept to one decimal, or `null`. `PUT /api/connections/{id}` also accepts the optional `?clear_credentials=true` query parameter to strip embedded credentials from the saved URLs (see [Security](#security)).
- `GET /api/connections/export` downloads the saved servers; `POST /api/connections/import` with `{"connections": [...]}` adds them, and answers with the servers `imported` and the entries `skipped`, with the reason for each.

Errors answer with `detail`, in English, and with a `code` and its `params` for programs that need to tell them apart.

## Security

### Protect the dashboard

Authentication is optional and disabled by default. To enable it with Docker Compose, set `LLAMABARN_PASSWORD` in the project's `.env` file to a long, unique password from a password manager. Use single quotes around the value to preserve literal dollar signs. Keep the file private and run `docker compose up -d --build`. For a direct Python launch, export the variable before starting the process. Sign in as `admin` using the browser prompt. Change the password and recreate the container to revoke the old password.

All users share the same administrative privileges. The dashboard, static files, API, API docs, and exports require the password when enabled. Scripts must use HTTP Basic authentication. For example, `curl -u admin http://127.0.0.1:11450/api/health` prompts for the password. Docker checks `GET /healthz`, which returns an empty 204 response without credentials.

[HTTP Basic](https://www.rfc-editor.org/rfc/rfc7617) does not encrypt credentials. For LAN access, use an HTTPS reverse proxy or an encrypted VPN. Keep the backend port accessible only through the protected route. Do not expose the dashboard to the public Internet.

### Protect each Ollama server

[Ollama's local API](https://docs.ollama.com/api/authentication) accepts requests without a login. Restrict each server's Ollama port to the LlamaBarn host and any other trusted clients that need direct access. Otherwise devices can bypass the dashboard. Use an authenticated HTTPS proxy if the network is untrusted.

Anyone with dashboard access can

- pull, change, and delete models on every saved server;
- add servers, which makes the LlamaBarn host connect to any address they enter, including other services on your network;
- send Wake-on-LAN packets.

Don't forward port 11450 on your router. Note that a server URL with a user name and password (`http://user:pass@host:11434`) is stored as typed in `connections.json`, which LlamaBarn writes readable only by the user it runs as (mode 0600, like its `.bak`). API responses and new exports omit the username and password from both Ollama and chat URLs. Re-enter Ollama credentials after importing. Chat links open without embedded credentials, so sign in at the chat app. Keep old exports private. Avoid secrets in paths or query strings, which remain visible.

When editing a server, the original credentials are retained only for an unchanged URL. Supply a full URL with new credentials to replace them. To remove credentials from both URLs, send the connection fields with `PUT /api/connections/{id}?clear_credentials=true`. Browser requests that change data must come from the dashboard's origin. Use HTTPS for remote access and restrict access to trusted users.

Running `python -m app` directly defaults to `127.0.0.1`. Set `LLAMABARN_HOST` to change the listening address. The Docker image listens on all interfaces inside the container. With host networking, set `LLAMABARN_HOST=127.0.0.1` under `environment` to retain local access only. See [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/) for network and version caveats.

The Hugging Face search is the only feature that has LlamaBarn itself reach the Internet: when you use it, the LlamaBarn host sends what you type to `huggingface.co`, with no account or token. Downloads go from Hugging Face to your Ollama server, as with any `ollama pull`.

## Local Development

### Backend (FastAPI)

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
OLLAMA_URL=http://localhost:11434 uvicorn app.main:app --reload --port 11450
```

Saved servers, benchmarks and presets go to `./data` in the repository unless `DATA_DIR` says otherwise.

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
- **Frontend:** React, TypeScript, Vite, Tailwind CSS; translations as JSON files, formatted with the browser's `Intl` (tests: Vitest, Testing Library)
- **Storage:** Three JSON files (`connections.json`, `benchmarks.json`, `presets.json`), written atomically, no database
- **Deployment:** Multi-stage Docker build (`python:3.12-slim`)

## License

GNU Affero General Public License v3.0 (AGPL-3.0) — see [LICENSE](LICENSE) for details.