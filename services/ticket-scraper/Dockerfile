FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    SCRAPER_HOST=0.0.0.0 SCRAPER_PORT=8766 \
    SCRAPER_DB_PATH=/data/scraper.db \
    USER_DATA_DIR=/app/user_data

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --uid 10002 --no-create-home scraper \
    && install -d -o scraper -g scraper -m 0700 /data /app/user_data

COPY bridge.py THIRD_PARTY_NOTICES.md ./
USER scraper
EXPOSE 8766
CMD ["python", "bridge.py"]
