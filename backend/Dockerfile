FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /bin/uv
WORKDIR /app/backend
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PATH="/app/backend/.venv/bin:$PATH"
COPY backend/pyproject.toml backend/uv.lock ./
COPY backend/oddsforge ./oddsforge
RUN uv sync --frozen --no-dev
COPY data/raw /app/data/raw
COPY data/reports /app/data/reports
RUN useradd --system --uid 10001 app && chown -R app /app/data
USER app
ENV ODDSFORGE_DATA_DIR=/app/data
EXPOSE 8000
# The first start builds the database and the walk-forward predictions from the bundled raw data. `ready` is
# written last, so a build that was interrupted starts again instead of serving half a database.
HEALTHCHECK --interval=15s --timeout=5s --start-period=600s \
  CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/ready', timeout=4)"
CMD ["sh", "-c", "[ -f /app/data/.ready ] || { oddsforge all && touch /app/data/.ready; } && exec oddsforge serve --host 0.0.0.0"]
