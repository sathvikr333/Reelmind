# The API as a container, for hosts that run Docker (Fly.io, Railway, a VPS).
# Render doesn't need this: render.yaml uses its native Python runtime.
#   docker build -t reelmind-api backend
#   docker run -p 8000:8000 --env-file backend/.env reelmind-api
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Dependencies first: this layer is reused until these files change.
COPY requirements.txt constraints.txt ./
RUN pip install -r requirements.txt

COPY . .

# Don't run as root inside the container.
RUN useradd --create-home --uid 10001 api
USER api

EXPOSE 8000
# Shell form so $PORT (set by most hosts) is expanded; 8000 by default.
CMD python -m scripts.migrate && \
    exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-proxy-headers --no-access-log
