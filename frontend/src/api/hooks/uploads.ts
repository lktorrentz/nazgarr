import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { api, unwrap } from '@/api/client'
import type { Schemas } from '@/api/client'
import type { NamingPreview } from '@/api/hooks/trackers'

export type UploadJob = Schemas['UploadJobDetail']
export type UploadJobSummary = Schemas['UploadJobSummary']
export type UploadTarget = Schemas['UploadTargetResponse']
// Le forme fisse dentro un upload, dall'OpenAPI (audit 2026-10-18): prima
// ogni componente le riscriveva a mano.
export type UploadDupe = Schemas['UploadDupeResponse']
export type UploadAnalysis = Schemas['UploadAnalysisResponse']
export type UploadLayout = Schemas['UploadLayoutResponse']

// Stati in cui il worker sta lavorando (nazgarr/upload/jobs.py WORKER_STATES):
// solo lì serve il polling, a un punto di approvazione o a job finito no.
export const WORKER_STATES = ['identifying', 'analyzing', 'queued', 'running']
const POLL_MS = 2000

// Anche a un punto di approvazione un target può avere un full hash check in corso.
const TARGET_WORKING_STATES = ['checking', 'verifying', 'preparing', 'uploading', 'seeding']

function isWorking(status: string | undefined) {
  return status !== undefined && WORKER_STATES.includes(status)
}

function isJobWorking(job: UploadJobSummary | undefined) {
  return !!job && (isWorking(job.status) || job.targets.some((target) => TARGET_WORKING_STATES.includes(target.status)))
}

// Un target 'done' col torrent fermo nel client, in attesa del suo recheck
// (nazgarr/upload/execute.py reconcile_held_seeds, ogni 30 s): il job è
// finito, ma l'esito arriva dopo (avviato, o "Riprova il seed"). Prima la
// pagina smetteva di aggiornarsi proprio lì (audit 2026-10-18).
const HELD_POLL_MS = 10_000

export function awaitsRecheck(job: UploadJobSummary | undefined) {
  return !!job && job.targets.some((target) => target.status === 'done' && target.error_message === 'seed_recheck_pending')
}

export function uploadPollInterval(job: UploadJobSummary | undefined): number | false {
  if (isJobWorking(job)) return POLL_MS
  return awaitsRecheck(job) ? HELD_POLL_MS : false
}

// Dopo una mutation che ha già messo il job aggiornato in ['uploads', id]:
// solo le liste da ricaricare, la coda e lo storico (un job ripreso o
// riprovato passa dall'uno all'altra) (audit 2026-10-18). Il prefisso
// ['uploads'] ricaricava anche il dettaglio appena scritto, gli avvisi e gli
// ordinamenti degli episodi.
function refreshList(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['uploads'], exact: true }),
    queryClient.invalidateQueries({ queryKey: HISTORY_KEY }),
  ])
}

// La coda: solo i job non finiti (pochi), interrogata ogni 2 s mentre il
// worker lavora. Lo storico è a pagine, a parte (useUploadHistory): prima
// ogni poll rimandava tutti gli upload di sempre (audit 2026-10-18).
export function useUploads() {
  return useQuery({
    queryKey: ['uploads'],
    queryFn: () => unwrap(api.GET('/api/uploads', { params: { query: { scope: 'active' } } })),
    refetchInterval: (query) => (query.state.data?.some(isJobWorking) ? POLL_MS : false),
  })
}

export const HISTORY_KEY = ['uploads', 'history']
export const HISTORY_PAGE_SIZE = 50

type UploadHistoryPage = Schemas['UploadHistoryResponse']

// Una pagina dello storico. Verso un'istanza remota di prima dello storico a
// pagine (le 0.9.x) la risposta la ricostruisce il client dalla lista di
// sempre (frontend/src/api/compat.ts, audit 2026-10-18, R10).
export type HistoryOutcome = 'all' | 'failed'

export async function fetchHistoryPage(
  pageParam: number | null, outcome: HistoryOutcome = 'all',
): Promise<UploadHistoryPage> {
  return unwrap(
    api.GET('/api/uploads/history', {
      params: {
        query: {
          limit: HISTORY_PAGE_SIZE,
          ...(pageParam === null ? {} : { before_id: pageParam }),
          ...(outcome === 'all' ? {} : { outcome }),
        },
      },
    }),
  )
}

// Lo storico, dal più recente, una pagina alla volta ("Carica altri"). Non
// si interroga da solo: lo rinnovano le mutation e la coda quando un job ne esce.
// outcome 'failed': solo quelli con un tracker fallito (la scheda "Falliti"),
// sotto la stessa chiave dello storico, così si rinnovano insieme.
export function useUploadHistory(outcome: HistoryOutcome = 'all') {
  return useInfiniteQuery({
    queryKey: outcome === 'all' ? HISTORY_KEY : [...HISTORY_KEY, outcome],
    queryFn: ({ pageParam }) => fetchHistoryPage(pageParam, outcome),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next_before_id ?? undefined,
  })
}

// Un job che lascia la coda (finito, annullato dal worker) entra nello
// storico: si ricarica solo allora, non a ogni poll della coda.
export function useHistoryFollowsQueue(activeIds: number[]) {
  const queryClient = useQueryClient()
  const previous = useRef<string | null>(null)
  const key = activeIds.join(',')
  useEffect(() => {
    const before = previous.current
    previous.current = key
    if (before === null || before === key) return
    const now = new Set(key.split(','))
    if (before.split(',').some((id) => id && !now.has(id))) {
      void queryClient.invalidateQueries({ queryKey: HISTORY_KEY })
    }
  }, [key, queryClient])
}

export function useUpload(uploadId: number | null) {
  return useQuery({
    queryKey: ['uploads', uploadId],
    queryFn: () => unwrap(api.GET('/api/uploads/{upload_id}', { params: { path: { upload_id: uploadId! } } })),
    enabled: uploadId !== null,
    refetchInterval: (query) => uploadPollInterval(query.state.data),
  })
}

export function useCreateUpload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['UploadCreateRequest']) => unwrap(api.POST('/api/uploads', { body })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['uploads'] }),
  })
}

export function useCancelUpload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (uploadId: number) =>
      unwrap(api.POST('/api/uploads/{upload_id}/cancel', { params: { path: { upload_id: uploadId } } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['uploads'] }),
  })
}

// Un upload annullato riparte da dove si era fermato.
export function useResumeUpload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (uploadId: number) =>
      unwrap(api.POST('/api/uploads/{upload_id}/resume', { params: { path: { upload_id: uploadId } } })),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', job.id], job)
      return refreshList(queryClient)
    },
  })
}

// Un nuovo tentativo dei tracker falliti, con le scelte già fatte
// (nazgarr/upload/jobs.py retry_failed); confirmInterrupted: anche quelli il
// cui invio si è interrotto, dopo averli controllati sul tracker.
export function useRetryUpload(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (confirmInterrupted: boolean) =>
      unwrap(
        api.POST('/api/uploads/{upload_id}/retry', {
          params: { path: { upload_id: uploadId } },
          body: { confirm_interrupted: confirmInterrupted },
        }),
      ),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

export function useDeleteUpload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (uploadId: number) =>
      unwrap(api.DELETE('/api/uploads/{upload_id}', { params: { path: { upload_id: uploadId } } })),
    // Il dettaglio del job eliminato va tolto, non ricaricato: un refetch
    // darebbe 404 e smonterebbe la pagina prima della navigazione.
    onSuccess: (_, uploadId) => {
      queryClient.removeQueries({ queryKey: ['uploads', uploadId] })
      return refreshList(queryClient) // anche lo storico, da cui si elimina
    },
  })
}

export function useUploadTrackers() {
  return useQuery({
    queryKey: ['uploads', 'trackers'],
    queryFn: () => unwrap(api.GET('/api/uploads/trackers')),
  })
}

// Per l'avviso sugli host di immagini prima di un upload.
export function useImageHostStatus() {
  return useQuery({
    queryKey: ['uploads', 'image-hosts'],
    queryFn: () => unwrap(api.GET('/api/uploads/image-hosts')),
  })
}

export type EpisodeOrders = Schemas['EpisodeOrdersResponse']
export type EpisodeOrder = Schemas['EpisodeOrderResponse']

// Gli ordinamenti degli episodi di una serie candidata (nazgarr/library/episode_orders.py):
// proposta, quanto ci combaciano i file, avviso, episodi tradotti.
export function useEpisodeOrders(uploadId: number, tmdbId: number | null) {
  return useQuery({
    queryKey: ['uploads', uploadId, 'episode-orders', tmdbId],
    queryFn: () =>
      unwrap(
        api.GET('/api/uploads/{upload_id}/episode-orders', {
          params: { path: { upload_id: uploadId }, query: { tmdb_id: tmdbId! } },
        }),
      ),
    enabled: tmdbId != null,
    staleTime: 10 * 60 * 1000,
  })
}

export function useConfirmMatch(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['UploadMatchRequest']) =>
      unwrap(api.POST('/api/uploads/{upload_id}/match', { params: { path: { upload_id: uploadId } }, body })),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

// "Dividi in episodi" al match (nazgarr/upload/split.py): conferma il match del
// pack e lo divide in un upload per episodio.
export function useSplitUpload(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['UploadMatchRequest']) =>
      unwrap(api.POST('/api/uploads/{upload_id}/split', { params: { path: { upload_id: uploadId } }, body })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['uploads'] }),
  })
}

export function useReidentify(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (forcedIds: Schemas['ForcedIds']) =>
      unwrap(
        api.POST('/api/uploads/{upload_id}/reidentify', {
          params: { path: { upload_id: uploadId } },
          body: { forced_ids: forcedIds },
        }),
      ),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

// Dalla decisione torna al match (un match automatico sbagliato).
export function useRematch(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/uploads/{upload_id}/rematch', { params: { path: { upload_id: uploadId } } })),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

export function useVerifyTarget(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ targetId, torrentIdRemote }: { targetId: number; torrentIdRemote: string }) =>
      unwrap(
        api.POST('/api/uploads/{upload_id}/targets/{target_id}/verify', {
          params: { path: { upload_id: uploadId, target_id: targetId } },
          body: { torrent_id_remote: torrentIdRemote },
        }),
      ),
    onSuccess: (job) => queryClient.setQueryData(['uploads', uploadId], job),
  })
}

// Di nuovo solo l'aggiunta al client di un upload pubblicato ma non in seed.
export function useRetrySeed(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (targetId: number) =>
      unwrap(
        api.POST('/api/uploads/{upload_id}/targets/{target_id}/retry-seed', {
          params: { path: { upload_id: uploadId, target_id: targetId } },
        }),
      ),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
    // Anche un tentativo fallito aggiunge il suo evento al registro.
    onError: () => queryClient.invalidateQueries({ queryKey: ['uploads', uploadId], exact: true }),
  })
}

export function useUpdateOverrides(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (overrides: Record<string, unknown>) =>
      unwrap(
        api.PUT('/api/uploads/{upload_id}/overrides', {
          params: { path: { upload_id: uploadId } },
          body: { overrides },
        }),
      ),
    onSuccess: (job) => queryClient.setQueryData(['uploads', uploadId], job),
  })
}

export function useApproveUpload(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    // scheduled_at: parte a quell'ora (ISO), null = appena tocca a lui.
    mutationFn: (body: Schemas['UploadApproveRequest']) =>
      unwrap(api.POST('/api/uploads/{upload_id}/approve', { params: { path: { upload_id: uploadId } }, body })),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

// Un upload in coda: un'altra ora di partenza, o subito (null).
export function useScheduleUpload(uploadId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (scheduledAt: string | null) =>
      unwrap(api.POST('/api/uploads/{upload_id}/schedule', {
        params: { path: { upload_id: uploadId } }, body: { scheduled_at: scheduledAt },
      })),
    onSuccess: (job) => {
      queryClient.setQueryData(['uploads', uploadId], job)
      return refreshList(queryClient)
    },
  })
}

export function useReorderQueue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (jobIds: number[]) => unwrap(api.PUT('/api/uploads/queue', { body: { job_ids: jobIds } })),
    onSuccess: (jobs) => queryClient.setQueryData(['uploads'], jobs),
  })
}

// Il pattern dei nomi dei file nel torrent (Settings > Upload). Risposte
// tipizzate dall'OpenAPI (audit 2026-10-18), non più forzate a mano.
export function useFileNaming() {
  return useQuery({
    queryKey: ['uploads', 'file-naming'],
    queryFn: () => unwrap(api.GET('/api/uploads/file-naming')),
  })
}

type NamingRulesShape = Record<string, unknown>

export function useSaveFileNaming() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (rules: NamingRulesShape) => unwrap(api.PUT('/api/uploads/file-naming', { body: { rules } })),
    onSuccess: (data) => queryClient.setQueryData(['uploads', 'file-naming'], data),
  })
}

export function useFileNamingPreview(rules: NamingRulesShape | null) {
  return useQuery({
    queryKey: ['uploads', 'file-naming', 'preview', rules],
    queryFn: (): Promise<NamingPreview> => unwrap(api.POST('/api/uploads/file-naming/preview', { body: { rules: rules! } })),
    enabled: rules !== null,
    placeholderData: (previous) => previous,
    retry: false,
  })
}
