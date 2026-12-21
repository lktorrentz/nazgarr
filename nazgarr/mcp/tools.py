"""Gli strumenti del server MCP (nazgarr/mcp/__init__.py).

Ogni strumento chiama le API JSON di sempre, nello stesso processo
(httpx.ASGITransport sull'app) e con le credenziali di chi chiama: stessi
controlli, stessa validazione, stesse risposte della web UI e del CLI. Una
chiave di sola lettura che chiedesse una scrittura riceverebbe il 403
dell'API anche se il controllo del livello qui sotto mancasse.

Le viste della libreria pesano diversi MB: gli strumenti filtrano e tagliano
qui, e ogni risultato passa da _trim, così a un modello arriva sempre una
risposta di dimensione ragionevole, con scritto cosa è stato tagliato.

I percorsi chiamati sono in Tool.paths: tests/test_consistency.py controlla
che esistano ancora nell'API, come per il CLI."""

import json
import unicodedata
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from nazgarr.core.errors import english

LEVELS = ("read", "write")
MAX_LIMIT = 200
_MAX_STRING = 4000  # caratteri di una stringa (un mediainfo, un messaggio)
_MAX_LIST = 100  # elementi di una lista annidata
_MAX_TEXT = 120_000  # caratteri del risultato intero


class ToolError(Exception):
    """Un errore da mostrare al modello come risultato dello strumento
    (isError), non come errore del protocollo."""


class Api:
    """Le API di Nazgarr, chiamate nello stesso processo con le credenziali
    di chi ha chiamato /api/mcp."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def request(self, method: str, path: str, params: dict | None = None, body: Any = None) -> Any:
        params = {k: v for k, v in (params or {}).items() if v is not None}
        response = await self.client.request(method, path, params=params or None,
                                             json=body if body is not None else None)
        if response.status_code >= 400:
            raise ToolError(_error_text(response))
        if response.status_code == 204 or not response.content:
            return None
        return response.json()

    async def get(self, path: str, **params) -> Any:
        return await self.request("GET", path, params)

    async def post(self, path: str, body: Any = None) -> Any:
        return await self.request("POST", path, body=body if body is not None else {})

    async def put(self, path: str, body: Any) -> Any:
        return await self.request("PUT", path, body=body)


def _error_text(response: httpx.Response) -> str:
    """Lo stesso testo inglese del CLI (nazgarr/cli_client/http.py)."""
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, dict) and "code" in detail:
        return f"HTTP {response.status_code}: {english(detail['code'], detail.get('params'))}"
    if isinstance(detail, list):
        parts = [f"{'.'.join(str(p) for p in d.get('loc', [])[1:])}: {d.get('msg')}" for d in detail]
        return f"HTTP {response.status_code}: invalid request: " + "; ".join(parts)
    return f"HTTP {response.status_code}" + (f": {detail}" if detail else "")


@dataclass(frozen=True)
class Tool:
    name: str
    title: str
    description: str
    level: str  # read | write
    properties: dict
    run: Callable[[Api, dict], Awaitable[Any]]
    paths: tuple[tuple[str, str], ...]  # (metodo, percorso) chiamati, per tests/test_consistency.py
    required: tuple[str, ...] = ()

    def describe(self) -> dict:
        read_only = self.level == "read"
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "inputSchema": {
                "type": "object",
                "properties": self.properties,
                "required": list(self.required),
                "additionalProperties": False,
            },
            # Nessuno strumento cancella o sostituisce qualcosa; tutti parlano
            # solo con questa istanza (i tracker li contatta Nazgarr stesso).
            "annotations": {
                "title": self.title,
                "readOnlyHint": read_only,
                "destructiveHint": False,
                "idempotentHint": read_only,
                "openWorldHint": False,
            },
        }


# --- argomenti ---------------------------------------------------------------

def _str(args: dict, name: str, *, required: bool = False, choices: tuple[str, ...] | None = None) -> str | None:
    value = args.get(name)
    if value is None or value == "":
        if required:
            raise ToolError(f"'{name}' is required")
        return None
    if not isinstance(value, str):
        raise ToolError(f"'{name}' must be a string")
    if choices is not None and value not in choices:
        raise ToolError(f"'{name}' must be one of: {', '.join(choices)}")
    return value


def _int(args: dict, name: str, *, required: bool = False, default: int | None = None,
         low: int | None = None, high: int | None = None) -> int | None:
    value = args.get(name)
    if value is None:
        if required:
            raise ToolError(f"'{name}' is required")
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise ToolError(f"'{name}' must be an integer")
    if low is not None and value < low:
        raise ToolError(f"'{name}' must be at least {low}")
    if high is not None and value > high:
        raise ToolError(f"'{name}' must be at most {high}")
    return value


def _int_list(args: dict, name: str) -> list[int] | None:
    value = args.get(name)
    if value is None:
        return None
    if not isinstance(value, list) or not all(isinstance(v, int) and not isinstance(v, bool) for v in value):
        raise ToolError(f"'{name}' must be a list of integers")
    return value


def _limit(args: dict, default: int) -> int:
    return _int(args, "limit", default=default, low=1, high=MAX_LIMIT)


def _fold(text: str | None) -> str:
    """Per cercare senza badare a maiuscole e accenti ("citta" trova "Città")."""
    decomposed = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


_CONTENT_TYPES = ("movie", "tv")
_LIMIT = {"type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "description": "Maximum results to return."}
_TRACKER = {
    "type": "string",
    "description": "Only this tracker's view: its id, its label or part of it, such as 'SHR' or 'Share Island' "
                   "(see list_trackers). With a tracker, files seeding only on other trackers have state "
                   "'seeding_elsewhere'. An unknown or ambiguous tracker is an error.",
}
_STATE = {
    "type": "string",
    "description": "Only files in this state. Library side: seeding, orphan_media, seeding_elsewhere. "
                   "Seeding side: seeding, ignored (seeding but not in the library), orphan_torrent, "
                   "seeding_elsewhere.",
}


async def _tracker(api: Api, args: dict) -> str | None:
    """Il filtro per tracker come id, per le API. Le API vogliono l'id e
    trattano ogni altro valore come "tutti i tracker" (tracker_scope.normalize):
    un modello che passasse l'etichetta avrebbe risposte senza filtro, quindi
    qui un'etichetta (o parte di essa) diventa il suo id, e un tracker che non
    c'è o che è ambiguo è un errore, mai un filtro ignorato."""
    value = _str(args, "tracker")
    if value is None:
        return None
    trackers = await api.get("/api/trackers")
    wanted = _fold(value.strip())
    if wanted.isascii() and wanted.isdigit():
        if any(t["id"] == int(wanted) for t in trackers):
            return str(int(wanted))
        raise ToolError(f"No tracker with id {value}. Trackers: {_tracker_names(trackers)}")
    exact = [t for t in trackers if _fold(t.get("label")) == wanted]
    partial = exact or [t for t in trackers if wanted in _fold(t.get("label"))]
    if len(partial) == 1:
        return str(partial[0]["id"])
    if not partial:
        raise ToolError(f"No tracker matches '{value}'. Trackers: {_tracker_names(trackers)}")
    raise ToolError(f"'{value}' matches more than one tracker: {_tracker_names(partial)}. Use its id.")


def _tracker_names(trackers: list[dict]) -> str:
    return ", ".join(f"{t['id']} = {t.get('label')}" for t in trackers) or "none configured"


# --- lettura -------------------------------------------------------------------

async def _status(api: Api, args: dict) -> Any:
    health = await api.get("/api/health")
    dashboard = await api.get("/api/dashboard")
    return {"version": health.get("version"), "dashboard": dashboard}


async def _recent_changes(api: Api, args: dict) -> Any:
    return await api.get("/api/dashboard/changes")


async def _library_search(api: Api, args: dict) -> Any:
    query = _fold(_str(args, "query"))
    content_type = _str(args, "content_type", choices=_CONTENT_TYPES)
    state = _str(args, "state")
    year = _int(args, "year")
    limit = _limit(args, 25)
    items = await api.get("/api/library/items", tracker=await _tracker(api, args), disk_id=_int(args, "disk_id"))
    found = [
        item for item in items
        if (not query or query in _fold(item.get("title")))
        and (content_type is None or item["content_type"] == content_type)
        and (year is None or item.get("year") == year)
        and (state is None or any(f["state"] == state for f in item["files"]))
    ]
    return {
        "total_matches": len(found),
        "items": [
            {
                "content_type": item["content_type"], "tmdb_id": item["tmdb_id"], "title": item.get("title"),
                "year": item.get("year"), "season": item.get("season_number"),
                "episode": item.get("episode_number"),
                "files": [
                    {"disk_id": f["disk_id"], "path": f["relative_path"], "size_bytes": f.get("size_bytes"),
                     "state": f["state"], "seeding_paths": f.get("linked_paths") or [],
                     "duplicate": f.get("duplicate", False), "in_review": f.get("in_review", False)}
                    for f in item["files"]
                ],
            }
            for item in found[:limit]
        ],
    }


async def _library_files(api: Api, args: dict) -> Any:
    side = _str(args, "side", choices=("media", "seed")) or "media"
    state = _str(args, "state")
    path_query = _fold(_str(args, "path_contains"))
    limit = _limit(args, 50)
    path = "/api/media-files" if side == "media" else "/api/seed-files"
    files = await api.get(path, tracker=await _tracker(api, args), disk_id=_int(args, "disk_id"))
    in_path = [f for f in files if not path_query or path_query in _fold(f["relative_path"])]
    found = [f for f in in_path if state is None or f["state"] == state]
    return {
        "state_counts": dict(Counter(f["state"] for f in in_path)),
        "total_matches": len(found),
        "files": [
            {key: f.get(key) for key in (
                "id", "disk_id", "relative_path", "size_bytes", "state", "stopped", "excluded", "linked_paths",
                "elsewhere_trackers", "seeding_copies", "content_type", "tmdb_id",
            ) if key in f}
            for f in found[:limit]
        ],
    }


async def _library_item(api: Api, args: dict) -> Any:
    content_type = _str(args, "content_type", required=True, choices=_CONTENT_TYPES)
    tmdb_id = _int(args, "tmdb_id", required=True, low=1)
    return await api.get(f"/api/library/items/{content_type}/{tmdb_id}")


async def _library_duplicates(api: Api, args: dict) -> Any:
    groups = await api.get("/api/library/duplicates", disk_id=_int(args, "disk_id"))
    kind = _str(args, "kind", choices=("copy", "hardlink"))
    found = [g for g in groups if kind is None or g.get("kind") == kind]
    return {"total_groups": len(found), "groups": found[:_limit(args, 25)]}


async def _torrents_not_imported(api: Api, args: dict) -> Any:
    data = await api.get("/api/torrents/not-imported")
    category = _str(args, "category")
    query = _fold(_str(args, "query"))
    torrents = [
        t for t in data.get("torrents", [])
        if (category is None or t.get("category") == category) and (not query or query in _fold(t.get("name")))
    ]
    return {
        **{k: v for k, v in data.items() if k != "torrents"},
        "total_matches": len(torrents),
        "torrents": torrents[:_limit(args, 50)],
    }


async def _review_queue(api: Api, args: dict) -> Any:
    return await api.get("/api/reviews/queue", limit=_limit(args, 25), offset=_int(args, "offset", low=0))


async def _failed_reseeds(api: Api, args: dict) -> Any:
    failed = await api.get("/api/reviews/failed")
    return {"total": len(failed), "seed_jobs": failed[:_limit(args, 25)]}


async def _list_uploads(api: Api, args: dict) -> Any:
    which = _str(args, "which", choices=("active", "history", "failed")) or "active"
    limit = _limit(args, 25)
    if which == "active":
        jobs = await api.get("/api/uploads", scope="active")
        return {"total": len(jobs), "jobs": jobs[:limit]}
    return await api.get("/api/uploads/history", limit=limit, before_id=_int(args, "before_id"),
                         outcome="failed" if which == "failed" else "all")


async def _upload_detail(api: Api, args: dict) -> Any:
    return await api.get(f"/api/uploads/{_int(args, 'upload_id', required=True, low=1)}")


async def _list_runs(api: Api, args: dict) -> Any:
    return await api.get("/api/runs", limit=_limit(args, 10))


async def _list_trackers(api: Api, args: dict) -> Any:
    return await api.get("/api/trackers")


async def _tracker_upload_profile(api: Api, args: dict) -> Any:
    return await api.get(f"/api/trackers/{_int(args, 'tracker_id', required=True, low=1)}/upload-profile")


async def _list_clients(api: Api, args: dict) -> Any:
    return await api.get("/api/torrent-clients")


async def _list_disks(api: Api, args: dict) -> Any:
    return await api.get("/api/disks")


_LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR")


async def _recent_logs(api: Api, args: dict) -> Any:
    level = _str(args, "min_level", choices=_LOG_LEVELS) or "WARNING"
    data = await api.get("/api/system/logs", min_level=level)
    query = _fold(_str(args, "query"))
    entries = [e for e in data.get("entries", []) if not query or query in _fold(e.get("message"))]
    return {"available": data.get("available"), "total_matches": len(entries),
            "entries": entries[:_limit(args, 50)]}


# --- azioni che preparano lavoro (chiave write) ----------------------------------

async def _start_library_scan(api: Api, args: dict) -> Any:
    return await api.post("/api/runs")


async def _search_item(api: Api, args: dict) -> Any:
    content_type = _str(args, "content_type", required=True, choices=_CONTENT_TYPES)
    tmdb_id = _int(args, "tmdb_id", required=True, low=1)
    return await api.post(f"/api/library/items/{content_type}/{tmdb_id}/search")


async def _refresh_not_imported(api: Api, args: dict) -> Any:
    data = await api.post("/api/torrents/not-imported/refresh")
    return {k: v for k, v in data.items() if k != "torrents"} | {"torrent_count": len(data.get("torrents", []))}


async def _create_upload(api: Api, args: dict) -> Any:
    disk_id = _int(args, "disk_id", required=True, low=1)
    relative_path = _str(args, "relative_path", required=True)
    body: dict[str, Any] = {"disk_id": disk_id, "relative_path": relative_path,
                            "tracker_ids": _int_list(args, "tracker_ids")}
    tmdb = _str(args, "tmdb")
    if tmdb is not None:
        body["forced_ids"] = {"tmdb": tmdb}
    return await api.post("/api/uploads", body)


async def _set_upload_overrides(api: Api, args: dict) -> Any:
    upload_id = _int(args, "upload_id", required=True, low=1)
    overrides = args.get("overrides")
    if not isinstance(overrides, dict):
        raise ToolError("'overrides' must be an object")
    return await api.put(f"/api/uploads/{upload_id}/overrides", {"overrides": overrides})


async def _preview_release_names(api: Api, args: dict) -> Any:
    tracker_id = _int(args, "tracker_id", required=True, low=1)
    profile = await api.get(f"/api/trackers/{tracker_id}/upload-profile")
    return await api.post(f"/api/trackers/{tracker_id}/upload-profile/naming/preview",
                          {"naming_rules": profile.get("naming_rules") or {}})


_APPROVE_IN_UI = (" Nothing is uploaded or changed until the user approves it in the Nazgarr web UI "
                  "(Uploads page).")

TOOLS: tuple[Tool, ...] = (
    Tool("get_status", "Nazgarr status",
         "Overview of this Nazgarr instance: version, library and seeding counts, torrent clients, pending "
         "reviews, uploads in progress, last scan and problems needing attention.",
         "read", {}, _status, (("GET", "/api/health"), ("GET", "/api/dashboard"))),
    Tool("get_recent_changes", "Recent changes",
         "What changed in the library and in the torrent clients with the latest scans.",
         "read", {}, _recent_changes, (("GET", "/api/dashboard/changes"),)),
    Tool("search_library", "Search the library",
         "Find movies and TV episodes in the media library by title (accents and case ignored), with each "
         "file's state: seeding (hardlinked into a seeding folder and in a client), orphan_media (not "
         "seeding), seeding_elsewhere (with a tracker filter: seeding only on other trackers, a quick upload "
         "candidate) and more. Returns content_type and tmdb_id for get_library_item.",
         "read", {
             "query": {"type": "string", "description": "Part of the title."},
             "content_type": {"type": "string", "enum": list(_CONTENT_TYPES)},
             "year": {"type": "integer"},
             "state": _STATE,
             "tracker": _TRACKER,
             "disk_id": {"type": "integer", "description": "Only files on this disk (see list_disks)."},
             "limit": _LIMIT,
         }, _library_search, (("GET", "/api/trackers"), ("GET", "/api/library/items"))),
    Tool("list_library_files", "Library or seeding files",
         "Files of the media library (side=media) or of the seeding folders (side=seed), with their state, "
         "hardlinked paths and, with a tracker filter, the other trackers they seed on. Always returns the "
         "count per state of the files matching path_contains, so it also answers 'how many orphans on "
         "tracker X'.",
         "read", {
             "side": {"type": "string", "enum": ["media", "seed"], "description": "Default media."},
             "state": _STATE,
             "path_contains": {"type": "string", "description": "Part of the relative path."},
             "tracker": _TRACKER,
             "disk_id": {"type": "integer"},
             "limit": _LIMIT,
         }, _library_files, (("GET", "/api/trackers"), ("GET", "/api/media-files"), ("GET", "/api/seed-files"))),
    Tool("get_library_item", "Library item detail",
         "Everything about one movie or series: files, hardlinks, torrents seeding it and on which "
         "trackers, duplicates, pending reviews.",
         "read", {
             "content_type": {"type": "string", "enum": list(_CONTENT_TYPES)},
             "tmdb_id": {"type": "integer"},
         }, _library_item, (("GET", "/api/library/items/{}/{}"),), required=("content_type", "tmdb_id")),
    Tool("list_duplicates", "Duplicate files",
         "Groups of files with the same content: kind=copy wastes space (different inodes), kind=hardlink "
         "is the same file under several paths.",
         "read", {"kind": {"type": "string", "enum": ["copy", "hardlink"]}, "disk_id": {"type": "integer"},
                  "limit": _LIMIT}, _library_duplicates, (("GET", "/api/library/duplicates"),)),
    Tool("list_not_imported_torrents", "Torrents not in the library",
         "Torrents in the clients whose files are not in the media library, grouped by category, with "
         "the summary per category.",
         "read", {"category": {"type": "string"}, "query": {"type": "string", "description": "Part of the name."},
                  "limit": _LIMIT}, _torrents_not_imported, (("GET", "/api/torrents/not-imported"),)),
    Tool("list_review_queue", "Reseeding review queue",
         "Matches found between library files and tracker torrents, waiting for the user's approval in "
         "the Reseeding page (approving creates hardlinks and adds torrents to a client).",
         "read", {"limit": _LIMIT, "offset": {"type": "integer", "minimum": 0}},
         _review_queue, (("GET", "/api/reviews/queue"),)),
    Tool("list_failed_reseeds", "Failed reseeds",
         "Approved reseeds that failed (hardlink or torrent client errors), with their error.",
         "read", {"limit": _LIMIT}, _failed_reseeds, (("GET", "/api/reviews/failed"),)),
    Tool("list_uploads", "Uploads",
         "Upload jobs: which=active (in progress or waiting for the user), history (finished) or failed "
         "(finished with at least one tracker failed). Each job has its status, targets and error.",
         "read", {"which": {"type": "string", "enum": ["active", "history", "failed"]},
                  "before_id": {"type": "integer", "description": "History paging: next_before_id of the "
                                                                    "previous page."},
                  "limit": _LIMIT},
         _list_uploads, (("GET", "/api/uploads"), ("GET", "/api/uploads/history"))),
    Tool("get_upload", "Upload detail",
         "One upload job in full: identification, analysis (media info, dupe check per tracker), proposed "
         "names and ids per tracker, and errors.",
         "read", {"upload_id": {"type": "integer"}}, _upload_detail, (("GET", "/api/uploads/{}"),),
         required=("upload_id",)),
    Tool("list_runs", "Scans", "The latest library scans and reseeding runs, with phases, counts and errors.",
         "read", {"limit": _LIMIT}, _list_runs, (("GET", "/api/runs"),)),
    Tool("list_trackers", "Trackers",
         "Configured trackers with their language, seed rules and upload profile (never their keys).",
         "read", {}, _list_trackers, (("GET", "/api/trackers"),)),
    Tool("get_upload_profile", "Tracker upload profile",
         "A tracker's upload profile: category, type and resolution ids, naming rules and templates, "
         "description template.",
         "read", {"tracker_id": {"type": "integer"}}, _tracker_upload_profile,
         (("GET", "/api/trackers/{}/upload-profile"),), required=("tracker_id",)),
    Tool("list_torrent_clients", "Torrent clients",
         "Configured torrent clients, their disks and torrent counts (never their passwords).",
         "read", {}, _list_clients, (("GET", "/api/torrent-clients"),)),
    Tool("list_disks", "Disks", "The disks and their media and seeding folders.",
         "read", {}, _list_disks, (("GET", "/api/disks"),)),
    Tool("get_recent_logs", "Recent log entries",
         "The latest entries of Nazgarr's log, newest first, from min_level up (default WARNING).",
         "read", {"min_level": {"type": "string", "enum": list(_LOG_LEVELS)},
                  "query": {"type": "string", "description": "Part of the message."}, "limit": _LIMIT},
         _recent_logs, (("GET", "/api/system/logs"),)),
    Tool("start_library_scan", "Start a library scan",
         "Start a scan now: rescans disks and torrent clients and searches trackers for orphan files. "
         "Matches found go to the review queue; nothing is hardlinked or added to a client without the "
         "user's approval.",
         "write", {}, _start_library_scan, (("POST", "/api/runs"),)),
    Tool("search_item_on_trackers", "Search trackers for an item",
         "Search the trackers now for the orphan files of one movie or series. At most it adds matches "
         "to the review queue, for the user to approve.",
         "write", {"content_type": {"type": "string", "enum": list(_CONTENT_TYPES)},
                   "tmdb_id": {"type": "integer"}},
         _search_item, (("POST", "/api/library/items/{}/{}/search"),), required=("content_type", "tmdb_id")),
    Tool("refresh_not_imported_torrents", "Refresh torrents not in the library",
         "Recompute which client torrents are not in the library (reads the clients, changes nothing).",
         "write", {}, _refresh_not_imported, (("POST", "/api/torrents/not-imported/refresh"),)),
    Tool("create_upload", "Prepare an upload",
         "Create an upload job for a file or folder of a disk (paths as in list_library_files or "
         "search_library). Nazgarr identifies the content and stops, waiting for the user to confirm the "
         "match; then it analyses the release and waits again for the final approval." + _APPROVE_IN_UI,
         "write", {
             "disk_id": {"type": "integer"},
             "relative_path": {"type": "string", "description": "File or folder, relative to the disk."},
             "tracker_ids": {"type": "array", "items": {"type": "integer"},
                             "description": "Default: every tracker with an upload profile."},
             "tmdb": {"type": "string", "description": "Force the TMDB id: '123', 'movie/123' or 'tv/123'."},
         }, _create_upload, (("POST", "/api/uploads"),), required=("disk_id", "relative_path")),
    Tool("set_upload_overrides", "Correct an upload's detected values",
         "Correct the values detected for an upload waiting for its decision (e.g. source, type, group, "
         "edition, languages): the proposed name and ids per tracker are recomputed." + _APPROVE_IN_UI,
         "write", {"upload_id": {"type": "integer"},
                   "overrides": {"type": "object", "description": "Field name to corrected value, as in the "
                                                                 "upload's detected values."}},
         _set_upload_overrides, (("PUT", "/api/uploads/{}/overrides"),), required=("upload_id", "overrides")),
    Tool("preview_release_names", "Preview release names",
         "The release names a tracker's saved naming rules give for built-in examples or the latest "
         "upload, one per template, with the value of each variable.",
         "write", {"tracker_id": {"type": "integer"}}, _preview_release_names,
         (("GET", "/api/trackers/{}/upload-profile"), ("POST", "/api/trackers/{}/upload-profile/naming/preview")),
         required=("tracker_id",)),
)

BY_NAME = {tool.name: tool for tool in TOOLS}


def available(level: str) -> list[Tool]:
    """Gli strumenti che questa credenziale può usare: con una chiave di
    lettura non si vedono nemmeno quelli che scrivono."""
    return [tool for tool in TOOLS if level == "write" or tool.level == "read"]


def _trim(value: Any) -> tuple[Any, bool]:
    """Stringhe e liste annidate troppo lunghe tagliate, con un segno."""
    if isinstance(value, str):
        if len(value) > _MAX_STRING:
            return value[:_MAX_STRING] + f"… [{len(value) - _MAX_STRING} more characters]", True
        return value, False
    if isinstance(value, list):
        cut = len(value) > _MAX_LIST
        items = []
        for item in value[:_MAX_LIST]:
            trimmed, item_cut = _trim(item)
            items.append(trimmed)
            cut = cut or item_cut
        if len(value) > _MAX_LIST:
            items.append(f"… [{len(value) - _MAX_LIST} more items]")
        return items, cut
    if isinstance(value, dict):
        cut = False
        out = {}
        for key, item in value.items():
            out[key], item_cut = _trim(item)
            cut = cut or item_cut
        return out, cut
    return value, False


def _text(value: Any) -> str:
    trimmed, cut = _trim(value)
    text = json.dumps(trimmed, ensure_ascii=False, default=str)
    if len(text) > _MAX_TEXT:
        return text[:_MAX_TEXT] + "\n… [result truncated: ask for fewer results with limit or a filter]"
    if cut:
        text += "\n[some long values or lists were shortened]"
    return text


async def call(tool: Tool, api: Api, arguments: dict, level: str) -> dict:
    """Il risultato di tools/call: il JSON della risposta come testo, o
    l'errore (isError) da far vedere al modello."""
    if tool.level == "write" and level != "write":
        return {"content": [{"type": "text", "text": "This tool needs a write API key."}], "isError": True}
    unknown = set(arguments) - set(tool.properties)
    if unknown:
        return {"content": [{"type": "text", "text": f"Unknown arguments: {', '.join(sorted(unknown))}"}],
                "isError": True}
    try:
        result = await tool.run(api, arguments)
    except ToolError as exc:
        return {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    return {"content": [{"type": "text", "text": _text(result)}], "isError": False}
