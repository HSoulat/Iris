# syntax=docker/dockerfile:1.7
FROM ghcr.io/astral-sh/uv:0.13.6@sha256:af22a52f5eafef3d78e551599d405c02df61919d18028f0cea8eda93bc9986d0 AS uv

FROM python:3.12.16-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df
# Debian security fixes not yet in the pinned base (linux-pam CVE-2025-6020; release 0.2.0
# image scan). Remove once python:3.12-slim-bookworm ships libpam 1.5.2-6+deb12u3.
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy

WORKDIR /app
COPY --from=uv /uv /uvx /bin/
COPY services/notifications/ /app/services/notifications/
COPY packages/security-python/ /app/packages/security-python/
COPY packages/observability-python/ /app/packages/observability-python/
COPY packages/events-python/ /app/packages/events-python/

RUN uv sync --locked --no-dev --no-editable --no-cache --project /app/services/notifications \
    && find /app/services/notifications/.venv -name uv_cache.json -delete \
    && find /app/services/notifications/.venv -name RECORD -exec sed -i '/uv_cache.json/d' {} + \
    && useradd --system --uid 10001 --create-home iris \
    && chown -R iris:iris /app

ENV PATH="/app/services/notifications/.venv/bin:${PATH}"
USER 10001:10001

EXPOSE 8000
CMD ["uvicorn", "notifications.main:app", "--host", "0.0.0.0", "--port", "8000"]
