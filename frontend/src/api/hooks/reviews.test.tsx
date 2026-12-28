import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { useApproveAll, useApproveAllStatus, useReviewQueue } from '@/api/hooks/reviews'

// Con gli hook veri: un filtro perso per strada approverebbe tutta la coda,
// con la conferma che mostra ancora i numeri filtrati.
const answer = (data: unknown) => ({ data, response: new Response() }) as never
const batch = { id: 'b', total: 0, verify: true, done: 0, approved: 0, skipped: 0, failed: 0, finished_at: 'now' }
const filters = { query: 'matrix', cross_seed: false }

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

describe('review queue filters', () => {
  beforeEach(() => {
    vi.spyOn(api, 'GET').mockResolvedValue(answer({ items: [], total: 0, offset: 0, next_offset: null }))
    vi.spyOn(api, 'POST').mockResolvedValue(answer(batch))
  })
  afterEach(() => vi.restoreAllMocks())

  it('reach the approval, and only when there are some', async () => {
    const { result } = renderHook(() => useApproveAll(), { wrapper })
    await act(() => result.current.mutateAsync({ includeBelowThreshold: false, filters }))
    expect(api.POST).toHaveBeenLastCalledWith('/api/reviews/approve-all', {
      body: { include_below_threshold: false, filters },
    })
    await act(() => result.current.mutateAsync({ includeBelowThreshold: true, filters: {} }))
    expect(api.POST).toHaveBeenLastCalledWith('/api/reviews/approve-all', { body: { include_below_threshold: true } })
  })

  it('reach the queue and the numbers of the confirmation', async () => {
    renderHook(() => useReviewQueue(filters), { wrapper })
    await waitFor(() => expect(api.GET).toHaveBeenLastCalledWith('/api/reviews/queue', {
      params: { query: { ...filters, offset: 0, limit: 100 } },
    }))
    renderHook(() => useApproveAllStatus(true, filters), { wrapper })
    await waitFor(() => expect(api.GET).toHaveBeenLastCalledWith('/api/reviews/approve-all', {
      params: { query: filters },
    }))
  })
})
