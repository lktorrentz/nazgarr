"""/api/mcp: il server MCP (nazgarr/mcp/), trasporto Streamable HTTP.

Dietro require_auth come ogni altra API (nazgarr/main.py): login o API key
(X-Api-Key). Qui una chiave di sola lettura entra anche in POST
(nazgarr/web/api_keys.py) e vede solo gli strumenti che leggono.

GET (lo stream SSE che il server potrebbe aprire) e DELETE (chiudere una
sessione) non servono a un server senza sessione: 405, come dice la spec."""

import httpx
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from nazgarr.mcp import protocol
from nazgarr.mcp.tools import Api
from nazgarr.web import api_keys

router = APIRouter(tags=["mcp"])

# Le intestazioni con le credenziali di chi chiama, girate alle chiamate
# interne: lo stesso accesso, né più né meno.
_CREDENTIAL_HEADERS = (api_keys.HEADER, "Authorization")
_INTERNAL_BASE = "http://nazgarr.internal"


def _level(request: Request) -> str:
    """Il livello della credenziale: quello della API key, o "write" per il
    login (può fare tutto)."""
    return getattr(request.state, "api_key_level", None) or "write"


def _cross_origin(request: Request) -> bool:
    """La spec chiede di controllare Origin contro il DNS rebinding: una
    pagina web non manda comunque X-Api-Key senza un CORS che l'app non
    concede, ma una richiesta da un'altra origine qui non ha motivo di
    esserci."""
    origin = request.headers.get("origin")
    if not origin:
        return False
    host = request.headers.get("host", "")
    return origin.split("://", 1)[-1].rstrip("/") != host


@router.post("/api/mcp", include_in_schema=False)
async def mcp_post(request: Request) -> Response:
    if _cross_origin(request):
        return JSONResponse({"detail": "Cross-origin requests are not allowed"}, status_code=403)
    message, error = protocol.parse(await request.body())
    if error is not None:
        return JSONResponse(error, status_code=400)
    if not protocol.is_request(message):
        return Response(status_code=202)  # notifica o risposta del client
    headers = {name: request.headers[name] for name in _CREDENTIAL_HEADERS if name in request.headers}
    transport = httpx.ASGITransport(app=request.app)
    async with httpx.AsyncClient(transport=transport, base_url=_INTERNAL_BASE, headers=headers,
                                 timeout=120.0) as client:
        reply = await protocol.handle(message, Api(client), _level(request))
    return JSONResponse(reply)


@router.api_route("/api/mcp", methods=["GET", "DELETE"], include_in_schema=False)
def mcp_other() -> Response:
    return Response(status_code=405, headers={"Allow": "POST"})
