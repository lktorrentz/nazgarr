import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ReseedingPage } from '@/pages/reseeding/ReseedingPage'

const approve = vi.fn()
const reject = vi.fn()
const fetchNextPage = vi.fn()
const retry = vi.fn()
let reviews: unknown[] = []
let seedJobs: unknown[] = []
let hasNextPage = false
let queueTotal: number | undefined = undefined
let isPlaceholderData = false
const queueFilters = vi.fn()
const statusFilters = vi.fn()
let queueError: Error | null = null
const refetch = vi.fn()
const approveAll = vi.fn()
let approveAllStatus: unknown = undefined
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const review = (id: number, name: string) => ({
  id, candidate_name: name, direction: 'media_to_torrent', confidence: 0.97, ambiguity_reason: null,
  status: 'pending', format: 'single', tracker_id: 1, tracker: 'T', tmdb_id: id, season_number: null,
  episode_number: null, media_item_id: id, layout: null, verify_status: null, seeding_on: [], seeding_here: [],
  torrent_client_id: null, client_category: null, client_tags: null,
})

vi.mock('@/api/hooks/reviews', () => ({
  useReviewQueue: (filters: unknown) => {
    queueFilters(filters)
    return queueError
      ? { data: undefined, isPending: false, isSuccess: false, isError: true, error: queueError, isFetching: false, refetch,
          hasNextPage: false, isFetchingNextPage: false, isPlaceholderData: false, fetchNextPage }
      : {
          data: { pages: [{ items: reviews, total: reviews.length, queue_total: queueTotal, offset: 0, next_offset: hasNextPage ? reviews.length : null }] },
          isPending: false, isSuccess: true, isError: false, error: null, isFetching: false, refetch,
          hasNextPage, isFetchingNextPage: false, isPlaceholderData, fetchNextPage,
        }
  },
  useApproveReview: () => ({ mutate: approve, isPending: false }),
  useRejectReview: () => ({ mutate: reject, isPending: false }),
  useDecideReviews: () => ({ mutate: vi.fn(), isPending: false }),
  useCandidateAudit: () => ({ data: [], isPending: false }),
  useSetReviewClientLabels: () => ({ mutate: vi.fn(), isPending: false }),
  useRecentSeedJobs: () => ({ data: seedJobs, isPending: false }),
  useRetryFailed: () => ({ mutate: retry, isPending: false }),
  useDeleteSeedJob: () => ({ mutate: vi.fn(), isPending: false }),
  useApproveAllStatus: (enabled: boolean, filters: unknown) => {
    statusFilters(filters)
    return { data: enabled ? approveAllStatus : undefined, isFetching: false }
  },
  useApproveAll: () => ({ mutate: approveAll, isPending: false }),
}))
vi.mock('@/api/hooks/fullChecks', () => ({
  useFullCheck: () => ({ data: undefined }),
  useFullChecks: () => ({ data: [] }),
  useStartFullCheck: () => ({ mutate: vi.fn(), isPending: false }),
  useCancelFullCheck: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/api/hooks/trackers', () => ({
  useTrackers: () => ({ data: [{ id: 1, label: 'T', enabled: true }, { id: 2, label: 'Old', enabled: false }] }),
}))
vi.mock('@/api/hooks/torrentClients', () => ({ useTorrentClientCategories: () => ({ data: undefined }) }))

describe('ReseedingPage review queue', () => {
  it('says the queue is empty only when it was read', () => {
    reviews = []
    render(<ReseedingPage />)
    expect(screen.getByText('No pending reviews.')).toBeTruthy()
  })

  it('shows a queue that failed to load as an error with Retry, not as an empty queue', () => {
    queueError = new Error('Service Unavailable')
    try {
      render(<ReseedingPage />)
      expect(screen.queryByText('No pending reviews.')).toBeNull()
      expect(screen.getByText('This list could not be loaded.')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(refetch).toHaveBeenCalledTimes(1)
    } finally {
      queueError = null
    }
  })

  it('approves and rejects the review of the row clicked', () => {
    reviews = [review(1, 'First.Movie.mkv'), review(2, 'Second.Movie.mkv')]
    render(<ReseedingPage />)
    const approveButtons = screen.getAllByRole('button', { name: 'Approve' })
    fireEvent.click(approveButtons[1])
    expect(approve).toHaveBeenCalledWith(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0])
    expect(reject).toHaveBeenCalledWith(1)
  })

  it('asks the server for the next page when the end of the queue comes into view', () => {
    const observed: IntersectionObserverCallback[] = []
    class FakeObserver {
      constructor(callback: IntersectionObserverCallback) {
        observed.push(callback)
      }
      observe() {}
      disconnect() {}
    }
    const original = globalThis.IntersectionObserver
    globalThis.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver
    try {
      reviews = Array.from({ length: 100 }, (_, i) => review(i + 1, `Movie.${i}.mkv`))
      hasNextPage = true
      render(<ReseedingPage />)
      // Tutta la pagina ricevuta, e il totale della coda in testa.
      expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(100)
      expect(screen.getByText('100 waiting for a decision')).toBeTruthy()
      observed.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      expect(fetchNextPage).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.IntersectionObserver = original
      hasNextPage = false
    }
  })
})

describe('ReseedingPage approve all', () => {
  const status = (over: object = {}) => ({
    recommended: 3, below_threshold: 2, verify_failed: 0, verify_before_execute: true, batch: null, ...over,
  })

  it('approves only the recommended unless the ones below the threshold are switched on', () => {
    reviews = [review(1, 'First.Movie.mkv')]
    approveAllStatus = status()
    render(<ReseedingPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve all' }))
    expect(screen.getByText('3 recommended (above the threshold)')).toBeTruthy()
    expect(screen.getByText(/one at a time: with many files it can take hours/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve 3' }))
    expect(approveAll).toHaveBeenLastCalledWith({ includeBelowThreshold: false, filters: {} })

    fireEvent.click(screen.getByRole('button', { name: 'Approve all' }))
    fireEvent.click(screen.getByRole('switch'))
    fireEvent.click(screen.getByRole('button', { name: 'Approve 5' }))
    expect(approveAll).toHaveBeenLastCalledWith({ includeBelowThreshold: true, filters: {} })
  })

  it('warns when nothing checks the hashes first and says which stay in the queue', () => {
    reviews = [review(1, 'First.Movie.mkv')]
    approveAllStatus = status({ recommended: 0, below_threshold: 0, verify_failed: 4, verify_before_execute: false })
    render(<ReseedingPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve all' }))
    expect(screen.getByText(/only the client’s recheck stops a wrong match/)).toBeTruthy()
    expect(screen.getByText('4 whose full hash check already failed stay in the queue.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Approve 0' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('has no button on an empty queue', () => {
    reviews = []
    render(<ReseedingPage />)
    expect(screen.queryByRole('button', { name: 'Approve all' })).toBeNull()
  })
})

describe('ReseedingPage queue filters', () => {
  const search = () => screen.getByPlaceholderText('Search title or torrent name…') as HTMLInputElement
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
  const type = (value: string) => {
    fireEvent.change(search(), { target: { value } })
    act(() => void vi.advanceTimersByTime(300))
  }
  beforeEach(() => {
    vi.useFakeTimers()
    reviews = [review(1, 'The.Matrix.mkv')]
    queueTotal = 1240
    approveAllStatus = {
      recommended: 1, below_threshold: 0, verify_failed: 0, verify_before_execute: true, filtered: true, batch: null,
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    queueTotal = undefined
    isPlaceholderData = false
  })

  it('searches on the server once the typing stops, and says how many results there are', () => {
    render(<ReseedingPage />)
    expect(queueFilters).toHaveBeenLastCalledWith({})
    fireEvent.change(search(), { target: { value: 'matrix' } })
    expect(queueFilters).toHaveBeenLastCalledWith({})
    act(() => void vi.advanceTimersByTime(300))
    expect(queueFilters).toHaveBeenLastCalledWith({ query: 'matrix' })
    expect(screen.getByText('1 of 1240 results')).toBeTruthy()
  })

  it('sends each chosen filter, disabled trackers too, and Reset clears them all', async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    render(<ReseedingPage />)
    await user.type(search(), 'matrix')
    for (const [filter, option] of [
      ['Tracker', 'Old'], ['Type', 'TV'], ['Confidence', 'Below the threshold'], ['Format', 'Packs'],
      ['Cross-seed', 'Not cross-seed'],
    ]) {
      await user.click(screen.getByRole('combobox', { name: filter }))
      await user.click(await screen.findByRole('option', { name: option }))
    }
    await waitFor(() => expect(queueFilters).toHaveBeenLastCalledWith({
      query: 'matrix', tracker_id: 2, content_type: 'tv', status: 'below_threshold', format: 'pack', cross_seed: false,
    }))
    await user.click(button('Reset'))
    await waitFor(() => expect(queueFilters).toHaveBeenLastCalledWith({}))
    expect(search().value).toBe('')
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('approves only the filtered results and says so', () => {
    render(<ReseedingPage />)
    type('matrix')
    fireEvent.click(button('Approve filtered'))
    expect(statusFilters).toHaveBeenLastCalledWith({ query: 'matrix' })
    expect(screen.getByText('Approve the filtered proposals?')).toBeTruthy()
    fireEvent.click(button('Approve 1'))
    expect(approveAll).toHaveBeenLastCalledWith({ includeBelowThreshold: false, filters: { query: 'matrix' } })
  })

  it('does not approve while what is typed is not what is listed', () => {
    const { rerender } = render(<ReseedingPage />)
    fireEvent.change(search(), { target: { value: 'matrix' } })
    expect(button('Approve all').disabled).toBe(true)
    act(() => void vi.advanceTimersByTime(300))
    expect(button('Approve filtered').disabled).toBe(false)
    isPlaceholderData = true // l'elenco di prima, in attesa di quello filtrato
    rerender(<ReseedingPage />)
    type('matrix 2')
    expect(button('Approve filtered').disabled).toBe(true)
  })

  it('gives no count of the results until they are read', () => {
    render(<ReseedingPage />)
    isPlaceholderData = true
    type('matrix')
    expect(screen.queryByText(/of 1240 results/)).toBeNull()
    isPlaceholderData = false
    queueError = new Error('Service Unavailable')
    try {
      type('matrix 2')
      expect(screen.queryByText(/results/)).toBeNull()
    } finally {
      queueError = null
    }
  })

  it('does not approve when the instance did not apply the filters', () => {
    approveAllStatus = { ...(approveAllStatus as object), filtered: undefined }
    render(<ReseedingPage />)
    type('matrix')
    fireEvent.click(button('Approve filtered'))
    expect(button('Approve 1').disabled).toBe(true)
  })

  it('has no filters on an older instance, which would ignore them', () => {
    queueTotal = undefined
    render(<ReseedingPage />)
    expect(screen.queryByPlaceholderText('Search title or torrent name…')).toBeNull()
    expect(screen.getByText('1 waiting for a decision')).toBeTruthy()
  })

  it('says that nothing matches, not that the queue is empty', () => {
    render(<ReseedingPage />)
    reviews = []
    type('nothing')
    expect(screen.getByText('No proposals match the filters.')).toBeTruthy()
    expect(screen.queryByText('No pending reviews.')).toBeNull()
    expect(button('Reset')).toBeTruthy()
  })
})

describe('ReseedingPage executions', () => {
  it('says a retry that asked for a recheck is waiting for it, not completed', () => {
    reviews = []
    seedJobs = [{
      id: 7, candidate_id: 3, candidate_name: 'Movie.mkv', direction: 'media_to_torrent', tracker: 'T',
      torrent_client: 'qb', final_status: 'failed', display_status: null, recheck_status: 'failed',
      recheck_skipped: false, error_message: 'Recheck failed, client state: stoppedDL', hardlink_created_at: null,
      torrent_added_at: null,
    }]
    try {
      render(<ReseedingPage />)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(retry).toHaveBeenCalledWith(7, expect.anything())
      const { onSuccess } = retry.mock.calls[0][1]
      onSuccess({ final_status: 'in_progress', recheck_status: 'pending', verify_check_id: null })
      expect(toast.info).toHaveBeenCalledWith('The client is checking it again: it starts only if the recheck passes.')
      onSuccess({ final_status: 'seeding', recheck_status: 'ok', verify_check_id: null })
      expect(toast.success).toHaveBeenCalledWith('Retry completed.')
    } finally {
      seedJobs = []
    }
  })

  it('shows the resurrection claimed before the add', () => {
    reviews = []
    seedJobs = [{
      id: 8, candidate_id: 4, candidate_name: 'Dead.mkv', direction: 'media_to_torrent', tracker: 'T',
      torrent_client: 'qb', final_status: 'seeding', display_status: null, recheck_status: 'ok',
      recheck_skipped: false, resurrection: 'claimed', error_message: null, hardlink_created_at: null,
      torrent_added_at: null,
    }]
    try {
      render(<ReseedingPage />)
      expect(screen.getByText('resurrection claimed')).toBeTruthy()
    } finally {
      seedJobs = []
    }
  })
})
