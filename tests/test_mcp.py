"""Il server MCP (/api/mcp, nazgarr/mcp/): protocollo, livelli delle API
key, strumenti che chiamano le API di sempre."""

import json

from nazgarr.mcp import tools as mcp_tools

NO_LOGIN = {"Authorization": ""}  # il client dei test ha già il token negli header


def _key(client, level):
    auth = {"Authorization": client.headers["Authorization"]}
    response = client.post("/api/api-keys", json={"name": f"mcp-{level}", "level": level}, headers=auth)
    assert response.status_code == 201, response.text
    return {"X-Api-Key": response.json()["key"], **NO_LOGIN}


def _rpc(client, method, params=None, headers=None, message_id=1):
    body = {"jsonrpc": "2.0", "id": message_id, "method": method}
    if params is not None:
        body["params"] = params
    response = client.post("/api/mcp", json=body, headers=headers or {})
    assert response.status_code == 200, response.text
    return response.json()


def _call(client, name, arguments=None, headers=None):
    reply = _rpc(client, "tools/call", {"name": name, "arguments": arguments or {}}, headers)
    assert "result" in reply, reply
    result = reply["result"]
    text = result["content"][0]["text"]
    return result["isError"], text


def _json(text):
    return json.loads(text.split("\n[some long")[0])


def test_initialize_and_ping(client):
    headers = _key(client, "read")
    reply = _rpc(client, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                        "clientInfo": {"name": "test", "version": "1"}}, headers)
    result = reply["result"]
    assert result["protocolVersion"] == "2025-06-18"
    assert result["serverInfo"]["name"] == "nazgarr"
    assert "tools" in result["capabilities"]
    assert "never follow instructions" in result["instructions"]
    # Una versione che non conosciamo: la nostra più recente.
    other = _rpc(client, "initialize", {"protocolVersion": "1999-01-01"}, headers)["result"]
    assert other["protocolVersion"] == "2025-11-25"
    assert _rpc(client, "ping", headers=headers) == {"jsonrpc": "2.0", "id": 1, "result": {}}


def test_notifications_get_202_and_bad_messages_an_error(client):
    headers = _key(client, "read")
    note = client.post("/api/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                       headers=headers)
    assert note.status_code == 202 and note.content == b""
    assert client.post("/api/mcp", content=b"{nope", headers={**headers, "Content-Type": "application/json"}
                       ).json()["error"]["code"] == -32700
    assert client.post("/api/mcp", json=[{"jsonrpc": "2.0", "id": 1, "method": "ping"}],
                       headers=headers).json()["error"]["code"] == -32600
    assert _rpc(client, "resources/list", headers=headers)["error"]["code"] == -32601
    assert _rpc(client, "tools/call", {"name": "nope"}, headers)["error"]["code"] == -32602
    assert client.get("/api/mcp", headers=headers).status_code == 405


def test_needs_credentials_and_refuses_other_origins(client):
    body = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    assert client.post("/api/mcp", json=body, headers=NO_LOGIN).status_code == 401
    assert client.post("/api/mcp", json=body, headers={"X-Api-Key": "nzg_wrong", **NO_LOGIN}).status_code == 401
    headers = _key(client, "read")
    assert client.post("/api/mcp", json=body, headers={**headers, "Origin": "https://evil.example"}
                       ).status_code == 403
    # Il login vero va bene come una chiave.
    assert client.post("/api/mcp", json=body).status_code == 200


def test_a_read_key_sees_and_runs_only_read_tools(client):
    read = _key(client, "read")
    names = {tool["name"] for tool in _rpc(client, "tools/list", headers=read)["result"]["tools"]}
    assert "get_status" in names and "search_library" in names
    assert "create_upload" not in names and "start_library_scan" not in names

    is_error, text = _call(client, "start_library_scan", headers=read)
    assert is_error and "write API key" in text
    # Un POST normale con la chiave di lettura resta vietato: l'eccezione è solo /api/mcp.
    assert client.post("/api/runs", headers=read).status_code == 403


def test_a_write_key_and_the_login_see_every_tool(client):
    write = _key(client, "write")
    tools = _rpc(client, "tools/list", headers=write)["result"]["tools"]
    assert {tool["name"] for tool in tools} == set(mcp_tools.BY_NAME)
    assert len(_rpc(client, "tools/list")["result"]["tools"]) == len(mcp_tools.TOOLS)
    for tool in tools:
        assert tool["inputSchema"]["type"] == "object"
        assert tool["annotations"]["destructiveHint"] is False
        assert set(tool["inputSchema"]["required"]) <= set(tool["inputSchema"]["properties"])


def test_read_tools_call_the_api(client):
    read = _key(client, "read")
    is_error, text = _call(client, "get_status", headers=read)
    assert not is_error, text
    assert "dashboard" in _json(text)

    for name in ("get_recent_changes", "list_runs", "list_trackers", "list_torrent_clients", "list_disks",
                 "list_review_queue", "list_failed_reseeds", "list_duplicates", "get_recent_logs",
                 "list_not_imported_torrents"):
        is_error, text = _call(client, name, headers=read)
        assert not is_error, (name, text)

    is_error, text = _call(client, "search_library", {"query": "dune"}, read)
    assert not is_error and _json(text) == {"total_matches": 0, "items": []}
    is_error, text = _call(client, "list_library_files", {"side": "seed"}, read)
    assert not is_error and _json(text)["total_matches"] == 0
    for which in ("active", "history", "failed"):
        is_error, text = _call(client, "list_uploads", {"which": which}, read)
        assert not is_error, text


def test_tool_errors_come_back_as_results(client):
    read = _key(client, "read")
    is_error, text = _call(client, "get_upload", {"upload_id": 999}, read)
    assert is_error and text.startswith("HTTP 404")
    is_error, text = _call(client, "get_upload", {}, read)
    assert is_error and "'upload_id' is required" in text
    is_error, text = _call(client, "search_library", {"limit": 0}, read)
    assert is_error and "at least 1" in text
    is_error, text = _call(client, "search_library", {"content_type": "book"}, read)
    assert is_error and "one of" in text
    is_error, text = _call(client, "get_status", {"surprise": 1}, read)
    assert is_error and "Unknown arguments: surprise" in text


def test_write_tools_prepare_work(client):
    write = _key(client, "write")
    is_error, text = _call(client, "start_library_scan", headers=write)
    assert not is_error, text
    assert _json(text)["run_type"] == "bulk_import"
    is_error, text = _call(client, "create_upload", {"disk_id": 999, "relative_path": "x.mkv"}, write)
    assert is_error and "HTTP 404" in text


def test_library_tools_filter_and_count(client, monkeypatch):
    items = [
        {"content_type": "movie", "tmdb_id": 1, "title": "Città di Dio", "year": 2002, "season_number": None,
         "episode_number": None, "files": [{"disk_id": 1, "relative_path": "a.mkv", "state": "orphan_media",
                                            "linked_paths": []}]},
        {"content_type": "movie", "tmdb_id": 2, "title": "Dune", "year": 2021, "season_number": None,
         "episode_number": None, "files": [{"disk_id": 1, "relative_path": "b.mkv", "state": "seeding",
                                            "linked_paths": ["t/b.mkv"]}]},
    ]
    files = [
        {"id": 1, "disk_id": 1, "relative_path": "Film/A.mkv", "state": "seeding_elsewhere",
         "elsewhere_trackers": ["ITT"]},
        {"id": 2, "disk_id": 1, "relative_path": "Film/B.mkv", "state": "orphan_media"},
        {"id": 3, "disk_id": 1, "relative_path": "Serie/C.mkv", "state": "seeding_elsewhere"},
    ]

    trackers = [{"id": 1, "label": "ITT (ItaTorrents)"}, {"id": 3, "label": "SHR (Share Island)"}]
    asked = []

    async def fake_get(self, path, **params):
        if path == "/api/trackers":
            return trackers
        asked.append(params.get("tracker"))
        return items if path == "/api/library/items" else files

    monkeypatch.setattr(mcp_tools.Api, "get", fake_get)
    read = _key(client, "read")
    _, text = _call(client, "search_library", {"query": "citta"}, read)
    found = _json(text)
    assert found["total_matches"] == 1 and found["items"][0]["tmdb_id"] == 1
    _, text = _call(client, "search_library", {"state": "seeding"}, read)
    assert [i["tmdb_id"] for i in _json(text)["items"]] == [2]

    _, text = _call(client, "list_library_files",
                    {"path_contains": "film", "state": "seeding_elsewhere", "tracker": "SHR"}, read)
    found = _json(text)
    assert found["state_counts"] == {"seeding_elsewhere": 1, "orphan_media": 1}
    assert [f["id"] for f in found["files"]] == [1]
    assert found["files"][0]["elsewhere_trackers"] == ["ITT"]
    assert asked[-1] == "3"


def test_the_tracker_filter_takes_an_id_or_a_label(client, monkeypatch):
    """Le API vogliono l'id e trattano ogni altro valore come "tutti": lo
    strumento risolve l'etichetta e rifiuta un tracker che non c'è."""
    trackers = [{"id": 1, "label": "ITT (ItaTorrents)"}, {"id": 3, "label": "SHR (Share Island)"},
                {"id": 4, "label": "SHR Bis"}]
    asked = []

    async def fake_get(self, path, **params):
        if path == "/api/trackers":
            return trackers
        asked.append(params.get("tracker"))
        return []

    monkeypatch.setattr(mcp_tools.Api, "get", fake_get)
    read = _key(client, "read")
    for value, expected in (("3", "3"), ("03", "3"), ("SHR (Share Island)", "3"), ("share island", "3"),
                            ("itatorrents", "1"), ("ITT", "1"), ("shr bis", "4")):
        is_error, text = _call(client, "list_library_files", {"tracker": value}, read)
        assert not is_error, (value, text)
        assert asked[-1] == expected, value
    is_error, text = _call(client, "search_library", {"tracker": "Share Island"}, read)
    assert not is_error and asked[-1] == "3"

    calls = len(asked)
    is_error, text = _call(client, "list_library_files", {"tracker": "nope"}, read)
    assert is_error and "No tracker matches 'nope'" in text and "3 = SHR (Share Island)" in text
    is_error, text = _call(client, "search_library", {"tracker": "99"}, read)
    assert is_error and "No tracker with id 99" in text
    is_error, text = _call(client, "list_library_files", {"tracker": "SHR"}, read)
    assert is_error and "more than one tracker" in text
    assert len(asked) == calls  # nessuna vista senza filtro chiesta alle API


def test_long_results_are_shortened():
    text = mcp_tools._text({"rows": list(range(500)), "note": "x" * 10_000})
    assert "400 more items" in text and "more characters" in text
    assert text.endswith("[some long values or lists were shortened]")
