"""Il server MCP di Nazgarr (Model Context Protocol, decisione dell'utente
2026-12-21): un assistente come Claude legge lo stato di Nazgarr e prepara
lavoro, con una API key, da /api/mcp.

- protocol.py: JSON-RPC 2.0 sul trasporto "Streamable HTTP" di MCP, senza
  sessione e senza stream (ogni POST ha la sua risposta in JSON);
- tools.py: gli strumenti, ognuno una o più chiamate alle API JSON di sempre,
  fatte nello stesso processo con le credenziali di chi chiama.

Due livelli: lettura (chiave read) e azioni che preparano senza toccare file
né client (chiave write: scansione, ricerca, creazione di un upload, che si
ferma comunque al primo punto di approvazione). Le approvazioni (review,
match e decisione di un upload, rimozioni) restano fuori: si fanno dalla UI.
"""
