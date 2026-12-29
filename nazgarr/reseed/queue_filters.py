"""Ricerca e filtri della coda di revisione (issue #44): gli stessi per le
pagine della coda e per "Approva tutti", applicati in review.queue_groups."""

import unicodedata
from typing import Literal

from pydantic import BaseModel, ConfigDict


class QueueFilters(BaseModel):
    """Tutti insieme (AND); None = quel filtro è spento. Un nome sconosciuto è
    un errore: ignorarlo farebbe approvare più di quanto chiesto."""

    model_config = ConfigDict(extra="forbid")

    query: str | None = None  # nel titolo o nel nome del torrent
    tracker_id: int | None = None
    content_type: Literal["movie", "tv"] | None = None
    status: Literal["recommended", "below_threshold"] | None = None
    format: Literal["pack", "single"] | None = None
    cross_seed: bool | None = None  # in seed su un altro tracker, sì o no

    @property
    def active(self) -> bool:
        return bool(self.query and self.query.strip()) or any(
            value is not None for name, value in self if name != "query")


def _words(text: str) -> str:
    """Senza maiuscole né accenti, con uno spazio al posto di ogni
    separatore: "The.Matrix_1999" e "the matrix 1999" sono uguali."""
    decomposed = unicodedata.normalize("NFKD", text)
    plain = "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()
    return " ".join("".join(c if c.isalnum() else " " for c in plain).split())


def matches_text(query: str, *texts: str | None) -> bool:
    """Ogni parola cercata è in uno dei testi. Una ricerca di sola
    punteggiatura non trova niente: non è una ricerca vuota."""
    wanted = _words(query).split()
    where = _words(" ".join(text or "" for text in texts))
    return bool(wanted) and all(word in where for word in wanted)
