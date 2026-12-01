"""Optional authentication with custom username/password and cross-client Bearer tokens."""

from base64 import urlsafe_b64decode, urlsafe_b64encode
from hashlib import scrypt, sha256
from hmac import compare_digest, digest
import json
import os
from threading import Lock
from time import time as now_ts


DEFAULT_USERNAME = 'admin'
DEFAULT_TOKEN_TTL_DAYS = 7
MAX_USERNAME_LENGTH = 64
MIN_PASSWORD_LENGTH = 6
MAX_PASSWORD_LENGTH = 128
MAX_LOGIN_ATTEMPTS = 5
ATTEMPT_WINDOW_SECONDS = 300
LOCKOUT_SECONDS = 60


class AuthConfigError(ValueError):
    """Raised when auth settings input fails validation."""


class LoginThrottle:
    """Simple per-client failed login attempt limiter."""

    def __init__(self):
        self._lock = Lock()
        self._attempts: dict[str, list[float]] = {}
        self._blocked_until: dict[str, float] = {}

    def check(self, key: str, now: float | None = None) -> int:
        current = now_ts() if now is None else now
        with self._lock:
            blocked = self._blocked_until.get(key, 0.0)
            if blocked > current:
                return int(blocked - current) + 1
            return 0

    def record_failure(self, key: str, now: float | None = None) -> None:
        current = now_ts() if now is None else now
        with self._lock:
            history = [t for t in self._attempts.get(key, ()) if current - t < ATTEMPT_WINDOW_SECONDS]
            history.append(current)
            if len(history) >= MAX_LOGIN_ATTEMPTS:
                self._blocked_until[key] = current + LOCKOUT_SECONDS
                self._attempts[key] = []
            else:
                self._attempts[key] = history

    def reset(self, key: str) -> None:
        with self._lock:
            self._attempts.pop(key, None)
            self._blocked_until.pop(key, None)


def _b64_encode(raw: bytes) -> str:
    return urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def _b64_decode(text: str) -> bytes:
    padding = '=' * (-len(text) % 4)
    return urlsafe_b64decode(text + padding)


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    derived = scrypt(password.encode('utf-8'), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f'scrypt${salt.hex()}${derived.hex()}'


def verify_password(password: str, stored_hash: str) -> bool:
    if not isinstance(password, str) or not isinstance(stored_hash, str):
        return False
    parts = stored_hash.split('$')
    if len(parts) != 3 or parts[0] != 'scrypt':
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    derived = scrypt(password.encode('utf-8'), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
    return compare_digest(derived, expected)


def _parse_bool(raw: str | None) -> bool | None:
    if raw is None or not raw.strip():
        return None
    normalized = raw.strip().lower()
    if normalized in {'1', 'true', 'yes', 'on'}:
        return True
    if normalized in {'0', 'false', 'no', 'off'}:
        return False
    return None


def token_ttl_seconds() -> int:
    raw = os.environ.get('AUTH_TOKEN_TTL_DAYS', '').strip()
    try:
        days = int(raw) if raw else DEFAULT_TOKEN_TTL_DAYS
    except ValueError:
        days = DEFAULT_TOKEN_TTL_DAYS
    days = max(1, min(days, 365))
    return days * 86400


def environment_auth_config() -> dict:
    """Resolve auth defaults from environment variables, including legacy ADMIN_PASSWORD."""
    legacy_password = os.environ.get('ADMIN_PASSWORD', '')
    env_password = os.environ.get('AUTH_PASSWORD', '') or legacy_password
    env_username = os.environ.get('AUTH_USERNAME', '').strip() or DEFAULT_USERNAME
    flag = _parse_bool(os.environ.get('AUTH_ENABLED'))
    if flag is None:
        enabled = bool(env_password)
    else:
        enabled = flag and bool(env_password)
    return {
        'enabled': enabled,
        'username': env_username,
        'password_plain': env_password,
        'password_hash': '',
        'token_version': 1,
        'origin': 'environment' if enabled else None,
    }


def load_effective_auth(db, override_password: str = '') -> dict:
    """Return effective auth settings, honoring test password override, DB config, then env."""
    if override_password:
        return {
            'enabled': True,
            'username': os.environ.get('AUTH_USERNAME', '').strip() or DEFAULT_USERNAME,
            'password_plain': override_password,
            'password_hash': '',
            'token_version': 1,
            'origin': 'override',
        }
    saved = db.get_auth_config()
    if isinstance(saved, dict) and 'enabled' in saved:
        return {
            'enabled': bool(saved.get('enabled')),
            'username': saved.get('username') or DEFAULT_USERNAME,
            'password_plain': '',
            'password_hash': saved.get('password_hash') or '',
            'token_version': int(saved.get('token_version') or 1),
            'origin': 'saved',
        }
    return environment_auth_config()


def check_credentials(config: dict, username: str | None, password: str) -> bool:
    if not config.get('enabled') or not isinstance(password, str) or not password:
        return False
    expected_user = config.get('username') or DEFAULT_USERNAME
    provided_user = expected_user if username is None else username
    if not isinstance(provided_user, str) or not compare_digest(provided_user.encode('utf-8'), expected_user.encode('utf-8')):
        return False
    if config.get('password_hash'):
        return verify_password(password, config['password_hash'])
    plain = config.get('password_plain') or ''
    if not plain:
        return False
    return compare_digest(password.encode('utf-8'), plain.encode('utf-8'))


def issue_token(secret_hex: str, config: dict, now: int | None = None) -> tuple[str, int]:
    issued_at = int(now_ts()) if now is None else int(now)
    expires_at = issued_at + token_ttl_seconds()
    payload = {
        'sub': config['username'],
        'ver': int(config.get('token_version') or 1),
        'iat': issued_at,
        'exp': expires_at,
    }
    encoded = _b64_encode(json.dumps(payload, separators=(',', ':'), ensure_ascii=False).encode('utf-8'))
    signature = _b64_encode(digest(bytes.fromhex(secret_hex), encoded.encode('ascii'), sha256))
    return f'{encoded}.{signature}', expires_at


def verify_token(secret_hex: str, token: str, config: dict, now: int | None = None) -> dict | None:
    if not config.get('enabled') or not isinstance(token, str) or '.' not in token:
        return None
    parts = token.split('.')
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return None
    encoded, signature = parts
    expected_sig = _b64_encode(digest(bytes.fromhex(secret_hex), encoded.encode('ascii'), sha256))
    if not compare_digest(signature, expected_sig):
        return None
    try:
        payload = json.loads(_b64_decode(encoded).decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    current = int(now_ts()) if now is None else int(now)
    if not isinstance(payload.get('exp'), int) or payload['exp'] <= current:
        return None
    if payload.get('sub') != config.get('username'):
        return None
    if payload.get('ver') != int(config.get('token_version') or 1):
        return None
    return payload


def validate_username(raw: object) -> str:
    if not isinstance(raw, str):
        raise AuthConfigError('账号必须是文本')
    username = raw.strip()
    if not 1 <= len(username) <= MAX_USERNAME_LENGTH:
        raise AuthConfigError(f'账号长度需在 1 至 {MAX_USERNAME_LENGTH} 个字符之间')
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in username):
        raise AuthConfigError('账号不能包含空格或控制字符')
    return username


def validate_new_password(raw: object) -> str:
    if not isinstance(raw, str):
        raise AuthConfigError('密码必须是文本')
    if not MIN_PASSWORD_LENGTH <= len(raw) <= MAX_PASSWORD_LENGTH:
        raise AuthConfigError(f'密码长度需在 {MIN_PASSWORD_LENGTH} 至 {MAX_PASSWORD_LENGTH} 个字符之间')
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise AuthConfigError('密码不能包含控制字符')
    return raw


def build_updated_auth_config(current: dict, data: object) -> tuple[dict, bool]:
    """Validate PUT /api/auth/settings payload and return (new_config, credentials_changed)."""
    if not isinstance(data, dict):
        raise AuthConfigError('登录设置参数无效')
    enabled = data.get('enabled')
    if type(enabled) is not bool:
        raise AuthConfigError('请选择是否开启登录验证')
    revoke_tokens = bool(data.get('revoke_tokens'))

    if current.get('enabled'):
        current_password = data.get('current_password')
        if not isinstance(current_password, str) or not check_credentials(current, current.get('username'), current_password):
            raise AuthConfigError('当前密码不正确')

    username = validate_username(data.get('username', current.get('username') or DEFAULT_USERNAME))
    new_password_raw = data.get('password')
    existing_hash = current.get('password_hash') or ''
    if not existing_hash and current.get('password_plain'):
        existing_hash = hash_password(current['password_plain'])

    password_changed = False
    if isinstance(new_password_raw, str) and new_password_raw != '':
        validated = validate_new_password(new_password_raw)
        password_hash = hash_password(validated)
        password_changed = True
    elif new_password_raw is not None and not isinstance(new_password_raw, str):
        raise AuthConfigError('密码必须是文本')
    else:
        password_hash = existing_hash

    if enabled and not password_hash:
        raise AuthConfigError(f'开启登录验证时请设置至少 {MIN_PASSWORD_LENGTH} 位的密码')

    changed = (
        enabled != bool(current.get('enabled'))
        or username != (current.get('username') or DEFAULT_USERNAME)
        or password_changed
        or revoke_tokens
    )
    version = int(current.get('token_version') or 1) + (1 if changed else 0)
    return {
        'enabled': enabled,
        'username': username,
        'password_hash': password_hash,
        'token_version': version,
    }, changed


def public_auth_settings(config: dict) -> dict:
    return {
        'enabled': bool(config.get('enabled')),
        'username': config.get('username') or DEFAULT_USERNAME,
        'password_set': bool(config.get('password_hash') or config.get('password_plain')),
        'origin': config.get('origin'),
    }
