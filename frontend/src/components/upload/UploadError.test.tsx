import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { UploadError } from '@/components/upload/UploadError'
import { errorHelp, errorMessage, errorTechnicalDetail, targetError } from '@/lib/upload'

describe('upload errors', () => {
  it('always shows a sentence, never the bare code', () => {
    // Solo il codice rimasto sul tracker, senza il suo evento: niente "{error}" appeso.
    expect(errorMessage({ code: 'upload_prepare_failed', params: {} })).toBe('Preparing the upload failed')
    expect(errorMessage({ code: 'upload_prepare_failed', params: { error: 'boom' } })).toBe('Preparing the upload failed: boom')
    expect(errorMessage({ code: 'never_seen_code', params: {} })).toBe('Unexpected error (never_seen_code).')
    // Il testo di un'eccezione non nostra resta com'è.
    expect(errorMessage({ code: 'Connection reset by peer', params: {} })).toBe('Connection reset by peer')
  })

  it('takes the last error event of the tracker, or the code left on it', () => {
    const events = [
      { target_id: 1, level: 'error', code: 'upload_failed', params: { error: 'old' } },
      { target_id: 2, level: 'error', code: 'reseed_failed', params: { error: 'other' } },
      { target_id: 1, level: 'error', code: 'upload_prepare_failed', params: { error: 'new' } },
    ]
    expect(targetError({ id: 1, error_message: 'upload_prepare_failed' }, events)?.params.error).toBe('new')
    expect(targetError({ id: 3, error_message: 'interrupted' }, events)).toEqual({ code: 'target_interrupted', params: {} })
    expect(targetError({ id: 3, error_message: null }, events)).toBeNull()
  })

  it('explains with the most precise help: errno, then the inner code, then the event', () => {
    const full = { code: 'upload_prepare_failed', params: { error: '[Errno 28] No space left on device', errno: 'ENOSPC' } }
    expect(errorHelp(full)).toMatch(/disk is full/)
    expect(errorTechnicalDetail(full)).toBe('upload_prepare_failed · ENOSPC\n[Errno 28] No space left on device')
    expect(errorHelp({ code: 'upload_prepare_failed', params: { error: 'x', errno: 'EPERM' } })).toMatch(/owner and permissions/)
    expect(errorHelp({ code: 'upload_failed', params: { error: 'upload_cross_device' } })).toMatch(/same mount/)
    expect(errorHelp({ code: 'upload_prepare_failed', params: { error: 'x' } })).toMatch(/before anything was sent/)
    expect(errorHelp({ code: 'never_seen_code', params: {} })).toMatch(/event log/)
  })

  it('keeps the explanation closed until asked', () => {
    render(<UploadError error={{ code: 'upload_prepare_failed', params: { error: 'boom', errno: 'EIO' } }} />)
    expect(screen.getByText('Preparing the upload failed: boom')).toBeTruthy()
    expect(screen.queryByText(/read or write error/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'What it means and what to do' }))
    expect(screen.getByText(/read or write error/)).toBeTruthy()
    expect(screen.getByText(/upload_prepare_failed · EIO/)).toBeTruthy()
  })
})
