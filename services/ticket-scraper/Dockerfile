FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    TM_ALLOW_GUI=0 \
    SCRAPER_HOST=0.0.0.0 SCRAPER_PORT=8766 \
    SCRAPER_DB_PATH=/data/scraper.db \
    USER_DATA_DIR=/app/user_data

RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk fontconfig libatomic1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright \
    && useradd --uid 10002 --no-create-home scraper \
    && install -d -o scraper -g scraper -m 0700 /data /app/user_data

COPY bridge.py tm_engine.py THIRD_PARTY_NOTICES.md ./
COPY vendor ./vendor
USER scraper
EXPOSE 8766
CMD ["python", "bridge.py"]
