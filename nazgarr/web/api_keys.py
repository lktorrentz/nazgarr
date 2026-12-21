"""API key per servizi e script (docs/ROADMAP.md Fase 10, decisione
dell'utente 2026-09-30: due livelli, lettura e scrittura).

Una chiave è "nzg_" più 32 byte casuali: si mostra una volta sola alla
creazione e si salva solo il suo SHA-256 (è già casuale e lunga: nessun
bisogno di un hash lento come per le password). Si passa nell'header
X-Api-Key.

- read: solo GET (e HEAD/OPTIONS);
- write: tutto quello che può fare chi ha fatto login, tranne gestire le
  API key, che richiede il login vero (require_login): una chiave rubata
  non può crearne altre per restare dentro.

Le azioni su file e client passano comunque dalla coda di approvazione,
come per chiunque.

Il server MCP (nazgarr/mcp/) riceve tutto in POST, anche le letture: lì una
chiave di sola lettura entra, e ogni strumento controlla da sé il livello
(le chiamate che fa all'API portano la stessa chiave, quindi una scrittura
con una chiave di lettura resta comunque un 403).
"""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy.orm import Session

from nazgarr.core.db_utils import as_utc
from nazgarr.core.models import ApiKey

HEADER = "X-Api-Key"
PREFIX = "nzg_"
LEVELS = ("read", "write")
READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
MCP_PATH = "/api/mcp"
# last_used_at si aggiorna al massimo una volta in questo intervallo: niente
# scrittura sul DB a ogni richiesta di uno script che fa polling.
TOUCH_EVERY = timedelta(minutes=1)


def hash_key(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def create(session: Session, name: str, level: str) -> tuple[ApiKey, str]:
    """(la riga, la chiave in chiaro: l'unica volta che esiste)."""
    if level not in LEVELS:
        raise ValueError(level)
    raw = PREFIX + secrets.token_urlsafe(32)
    key = ApiKey(name=name.strip(), prefix=raw[:12], key_hash=hash_key(raw), level=level)
    session.add(key)
    session.commit()
    return key, raw


def authenticate(session: Session, raw: str) -> ApiKey | None:
    if not raw or not raw.startswith(PREFIX):
        return None
    key = session.query(ApiKey).filter_by(key_hash=hash_key(raw)).one_or_none()
    if key is None or key.revoked_at is not None:
        return None
    now = datetime.now(UTC)
    last = as_utc(key.last_used_at)
    if last is None or now - last >= TOUCH_EVERY:
        key.last_used_at = now
        session.commit()
    return key


def allows(key: ApiKey, method: str, path: str | None = None) -> bool:
    return key.level == "write" or method.upper() in READ_METHODS or path == MCP_PATH


def revoke(session: Session, key: ApiKey) -> None:
    if key.revoked_at is None:
        key.revoked_at = datetime.now(UTC)
        session.commit()
