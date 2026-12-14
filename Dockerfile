# syntax=docker/dockerfile:1

# ---- Stage 1: build the web UI ------------------------------------------------
FROM node:26-slim AS ui
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- Stage 2: the API, which also serves the built UI ------------------------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    LLAMABARN_HOST=0.0.0.0 \
    PORT=11450 \
    DATA_DIR=/data

WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt
COPY backend/app ./app
# config.py looks for the UI in ../frontend/dist, relative to the backend.
COPY --from=ui /app/frontend/dist /app/frontend/dist

# The saved servers, benchmarks and presets live in /data (mount it to keep
# them). The app starts as root only to hand a freshly created /data mount to
# this user, then drops to it before serving anything (app/runtime.py).
RUN groupadd --system --gid 10001 llamabarn \
    && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin llamabarn \
    && mkdir /data \
    && chown llamabarn:llamabarn /data

EXPOSE 11450
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/healthz' % os.environ.get('PORT', '11450'), timeout=4)"]
CMD ["python", "-m", "app"]
