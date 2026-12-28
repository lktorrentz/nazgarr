import type { Schemas } from '@/api/client'

// Ricerca e filtri della coda di Reseeding (nazgarr/reseed/queue_filters.py).
export type ReviewFilters = Schemas['QueueFilters']

// Solo i filtri accesi: è la chiave della query e quello che va al server.
export function activeFilters(filters: ReviewFilters): ReviewFilters {
  const query = filters.query?.trim()
  return Object.fromEntries(
    Object.entries({ ...filters, query: query || null }).filter(([, value]) => value != null),
  ) as ReviewFilters
}

export function hasFilters(filters: ReviewFilters): boolean {
  return Object.keys(activeFilters(filters)).length > 0
}
