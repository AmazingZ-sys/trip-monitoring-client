FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    APP_HOST=0.0.0.0 DATABASE_PATH=/data/farewatch.db
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --uid 10001 --no-create-home farewatch \
    && install -d -o farewatch -g farewatch -m 0700 /data
COPY farewatch ./farewatch
USER farewatch
EXPOSE 8787
CMD ["python", "-m", "farewatch"]
