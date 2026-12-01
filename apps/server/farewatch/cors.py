"""Configurable CORS support for Vercel, Electron, and mobile clients."""

import os


DEFAULT_CORS_ORIGINS = (
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
    'app://-',
    'capacitor://localhost',
    'http://localhost',
    'https://localhost',
    'null',
)


def parse_cors_origins(raw: str | list[str] | tuple[str, ...] | None = None) -> set[str]:
    if raw is None:
        raw = os.environ.get('CORS_ORIGINS', '')
    if isinstance(raw, (list, tuple, set)):
        items = [str(item).strip() for item in raw if str(item).strip()]
    else:
        items = [item.strip() for item in str(raw).split(',') if item.strip()]
    origins = set(DEFAULT_CORS_ORIGINS)
    origins.update(items)
    return origins


def match_origin(origin: str | None, allowed: set[str]) -> str | None:
    if not origin:
        return None
    if '*' in allowed:
        return origin
    if origin in allowed:
        return origin
    return None


def apply_cors_headers(response, origin: str | None, allowed: set[str]):
    matched = match_origin(origin, allowed)
    if not matched:
        return response
    response.headers['Access-Control-Allow-Origin'] = matched
    response.headers['Vary'] = 'Origin'
    response.headers['Access-Control-Allow-Credentials'] = 'true'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Farewatch'
    response.headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS'
    response.headers['Access-Control-Max-Age'] = '3600'
    return response
