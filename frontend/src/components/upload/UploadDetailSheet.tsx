import { ExternalLinkIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { posterUrl, useMetadataDetails } from '@/api/hooks/metadata'
import { useUpload, type UploadJob } from '@/api/hooks/uploads'
import { AuthedPoster } from '@/components/AuthedPoster'
import { DeleteUploadButton } from '@/components/upload/DeleteUploadButton'
import { isBusy } from '@/components/upload/jobState'
import { MediaInfoPreview } from '@/components/upload/MediaInfoPreview'
import { MetadataLinks } from '@/components/upload/MetadataLinks'
import { RetryUploadButton } from '@/components/upload/RetryUploadButton'
import { TargetWarning } from '@/components/upload/TargetWarning'
import { UploadError } from '@/components/upload/UploadError'
import { ActionBadge } from '@/components/upload/TrackerCheckCard'
import { UploadEventLog } from '@/components/upload/UploadEventLog'
import { UploadStatusBadge } from '@/components/upload/UploadStatusBadge'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { t } from '@/lib/i18n'
import { formatBytes } from '@/lib/library-filters'
import type { MediaInfoSummary } from '@/lib/mediainfo'
import { parseApiDate } from '@/lib/time'
import { dupeUrl, sourceLabel, targetError } from '@/lib/upload'
import { safeHref } from '@/lib/safeUrl'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-sm font-medium hover:underline">{title}</CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

function Facts({ job }: { job: UploadJob }) {
  const analysis = job.analysis
  const rows: [string, ReactNode][] = []
  if (job.seasons.length > 0) rows.push([t('upload.history.seasons'), `${job.seasons.join(', ')}${job.episode != null ? ` · E${job.episode}` : ''}`])
  if (analysis?.total_size_bytes != null) rows.push([t('upload.history.size'), `${formatBytes(analysis.total_size_bytes)} · ${t('upload.history.files', { count: analysis.file_count })}`])
  if (job.created_at) rows.push([t('upload.history.created'), parseApiDate(job.created_at).toLocaleString()])
  if (job.finished_at) rows.push([t('upload.history.finished'), parseApiDate(job.finished_at).toLocaleString()])
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 font-mono break-all">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// Il dettaglio di un upload dallo storico: poster e dati del contenuto, esito
// per tracker con i link (il torrent pubblicato e quelli già trovati sul
// tracker), anteprima MediaInfo; registro, screenshot e descrizioni a scomparsa.
export function UploadDetailSheet({ uploadId, onClose }: { uploadId: number | null; onClose: () => void }) {
  const { data: job } = useUpload(uploadId)
  const details = useMetadataDetails(job?.tmdb_id ? job.content_type : null, job?.tmdb_id ?? null)
  const mediainfo = (job?.analysis?.mediainfo ?? null) as MediaInfoSummary | null

  return (
    <Sheet open={uploadId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-6xl">
        {job && (
          <>
            <SheetHeader>
              {/* pr-10: il titolo non passa sotto la X di chiusura. */}
              <SheetTitle className="flex flex-wrap items-center gap-2 pr-10 break-words">
                {job.title ? `${job.title}${job.year ? ` (${job.year})` : ''}` : t('upload.untitled')}
                {job.kind && <Badge variant="outline">{t(`upload.kind.${job.kind}`)}</Badge>}
                <UploadStatusBadge status={job.status} />
              </SheetTitle>
              <SheetDescription className="truncate font-mono text-xs" title={sourceLabel(job)}>
                {sourceLabel(job)}
              </SheetDescription>
            </SheetHeader>
            <div className="grid min-w-0 gap-5 px-4 pb-6">
              <div className="flex min-w-0 gap-4">
                {job.tmdb_id && job.content_type && (
                  <AuthedPoster
                    contentType={job.content_type}
                    tmdbId={job.tmdb_id}
                    hasPoster
                    url={posterUrl({ content_type: job.content_type as 'movie' | 'tv', tmdb_id: job.tmdb_id, poster_path: job.poster_path })}
                    className="aspect-[2/3] w-20 shrink-0 overflow-hidden rounded-md sm:w-28"
                  />
                )}
                <div className="grid min-w-0 content-start gap-2">
                  {details.data?.overview && <p className="line-clamp-4 text-xs leading-relaxed">{details.data.overview}</p>}
                  {details.data && details.data.genres.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {details.data.genres.map((genre) => (
                        <Badge key={genre} variant="secondary">{genre}</Badge>
                      ))}
                    </div>
                  )}
                  <Facts job={job} />
                  <MetadataLinks job={job} />
                </div>
              </div>

              <div className="grid min-w-0 gap-2">
                {job.targets.map((target) => {
                  const matches = target.dupes.filter((d) => d.verdict !== 'different')
                  const failure = target.error_message ? targetError(target, job.events) : null
                  return (
                    <div key={target.id} className="grid min-w-0 gap-1.5 rounded-md border p-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">{target.tracker_label}</span>
                        {target.action && <ActionBadge action={target.action} />}
                        <UploadStatusBadge status={target.status} />
                        {target.remote_url && (
                          <a href={safeHref(target.remote_url)} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs hover:underline">
                            {t('upload.result.openOnTracker')}
                            <ExternalLinkIcon className="size-3" />
                          </a>
                        )}
                      </div>
                      {target.approved_name && <p className="font-mono break-all">{target.approved_name}</p>}
                      {target.info_hash && <p className="font-mono break-all text-muted-foreground">{target.info_hash}</p>}
                      {/* Un tracker pubblicato non ancora in seed (in attesa del recheck, o
                          col seed fallito) è un avviso tradotto, non un errore in rosso. */}
                      {target.status === 'done' && target.error_message && <TargetWarning code={target.error_message} />}
                      {target.status !== 'done' && failure && <UploadError error={failure} />}
                      {matches.length > 0 && (
                        <div className="grid min-w-0 gap-0.5">
                          <span className="text-muted-foreground">{t('upload.history.matchesOnTracker')}</span>
                          {matches.map((d) => {
                            const url = dupeUrl(target, d.torrent_id_remote)
                            return (
                              <span key={d.torrent_id_remote} className="flex min-w-0 items-center gap-2">
                                <Badge variant="outline" className="h-4 px-1 text-[10px]">{t(`upload.dupes.verdict.${d.verdict}`)}</Badge>
                                {url ? (
                                  <a href={safeHref(url)} target="_blank" rel="noreferrer" className="truncate font-mono hover:underline" title={d.name}>{d.name}</a>
                                ) : (
                                  <span className="truncate font-mono" title={d.name}>{d.name}</span>
                                )}
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <MediaInfoPreview summary={mediainfo} fullText={job.mediainfo_text} />

              <Card className="min-w-0">
                <Collapsible>
                  <CardHeader>
                    <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left">
                      <CardTitle className="text-base">
                        {t('upload.activity')}{' '}
                        <span className="text-xs font-normal text-muted-foreground tabular-nums">{job.events.length}</span>
                      </CardTitle>
                      <span className="text-xs text-muted-foreground">{t('upload.history.show')}</span>
                    </CollapsibleTrigger>
                  </CardHeader>
                  <CollapsibleContent>
                    <CardContent>
                      <UploadEventLog events={job.events} targets={job.targets} />
                    </CardContent>
                  </CollapsibleContent>
                </Collapsible>
              </Card>
              {job.screenshot_urls.length > 0 && (
                <Section title={t('upload.history.screenshots', { count: job.screenshot_urls.length })}>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {job.screenshot_urls.map((url) => (
                      <a key={url} href={safeHref(url)} target="_blank" rel="noreferrer" className="truncate font-mono text-xs hover:underline">
                        {url}
                      </a>
                    ))}
                  </div>
                </Section>
              )}
              {job.targets
                .filter((target) => job.descriptions[target.id])
                .map((target) => (
                  <Section key={target.id} title={t('upload.history.description', { tracker: target.tracker_label })}>
                    <pre className="max-h-80 overflow-auto rounded bg-muted p-2 text-[11px] leading-tight whitespace-pre-wrap">
                      {job.descriptions[target.id]}
                    </pre>
                  </Section>
                ))}
              <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                <RetryUploadButton job={job} size="default" />
                <DeleteUploadButton uploadId={job.id} busy={isBusy(job)} onDeleted={onClose} />
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
