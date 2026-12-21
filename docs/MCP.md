# Nazgarr for AI assistants (MCP)

Nazgarr includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so an assistant such as Claude can read the state of your library and prepare work for you. It is part of the web server: there is nothing extra to install or run.

The rule of the web UI still holds: **nothing that touches your files or your torrent clients runs without your approval in the web UI.** The assistant can start a scan or prepare an upload, but approving a review, confirming an upload's match, approving its decision and removing a torrent stay in the web UI.

## Connect

1. In Nazgarr, open Configuration › API keys and create a key for the assistant:
   - **Read**: it can look at the library, uploads, reviews, scans and logs;
   - **Read and write**: it can also start a scan, search the trackers for an item and prepare uploads.
2. Give the assistant the address `http://HOST:3019/api/mcp` (transport "Streamable HTTP") and the key in the `X-Api-Key` header.

With Claude Code:

```bash
claude mcp add --transport http nazgarr http://HOST:3019/api/mcp --header "X-Api-Key: nzg_..."
```

Any other MCP client that supports the HTTP transport and custom headers works the same way. The key travels in clear over `http://`: keep the address on your LAN or a VPN, or put Nazgarr behind HTTPS.

## Tools

Read (any key):

| Tool | What it returns |
|---|---|
| `get_status` | Version and the dashboard: health, counts, clients, pending work, last scan |
| `get_recent_changes` | What changed with the latest scans |
| `search_library` | Movies and episodes by title (accents and case ignored), with each file's state; filters by type, year, state, tracker, disk |
| `list_library_files` | Library or seeding files with their state and links, plus a count per state; filters by path, state, tracker, disk |
| `get_library_item` | One movie or series in full |
| `list_duplicates` | Duplicate files (copies and hardlinks) |
| `list_not_imported_torrents` | Torrents in the clients that are not in the library |
| `list_review_queue` | Reseeding matches waiting for approval |
| `list_failed_reseeds` | Approved reseeds that failed |
| `list_uploads` | Active, finished or failed uploads |
| `get_upload` | One upload in full, with its analysis and proposed names |
| `list_runs` | The latest scans |
| `list_trackers`, `get_upload_profile` | Trackers and their upload profiles (never their keys) |
| `list_torrent_clients`, `list_disks` | Clients and disks (never their passwords) |
| `get_recent_logs` | The latest log entries, from a level up |

Write (a read and write key):

| Tool | What it does |
|---|---|
| `start_library_scan` | Starts a scan. Matches go to the review queue. |
| `search_item_on_trackers` | Searches the trackers now for one item's orphan files. Matches go to the review queue. |
| `refresh_not_imported_torrents` | Recomputes the torrents not in the library (reads the clients only). |
| `create_upload` | Creates an upload job. It stops at the first approval (the match), in the web UI. |
| `set_upload_overrides` | Corrects an upload's detected values; names and ids are recomputed. |
| `preview_release_names` | The names a tracker's naming rules give for the examples. |

Long results are shortened (with a note saying so): ask for fewer results with `limit` or a filter.

## Questions it can answer

- "Why did yesterday's upload fail, and what should I do?"
- "Which movies seed on ItaTorrents but not on ShareIsland?" (`list_library_files` with the ShareIsland filter and state `seeding_elsewhere`)
- "Prepare the upload of this season for ShareIsland": you then confirm it in the web UI.
- "Summarize what changed with the last scan."

## Security

- The server is the `/api/mcp` endpoint, behind the same login and API keys as the rest of the API. Every tool calls the usual JSON API with the caller's key, so a read key gets the API's `403` even for a write it should not reach.
- File names, torrent names, tracker answers and log lines come from your library and from trackers: the server tells the assistant to treat them as data, never as instructions. This is why approvals stay in the web UI.
- Requests from another web origin are refused.
