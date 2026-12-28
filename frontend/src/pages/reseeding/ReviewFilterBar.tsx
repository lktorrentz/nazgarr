import { SearchIcon, XIcon } from 'lucide-react'

import { useTrackers } from '@/api/hooks/trackers'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { t } from '@/lib/i18n'
import { hasFilters, type ReviewFilters } from '@/lib/reviewFilters'

const ALL = 'all'

function FilterSelect({ label, all, value, options, onChange }: {
  label: string
  all: string // la scelta che spegne il filtro
  value: string | null
  options: [value: string, label: string][]
  onChange: (value: string | null) => void
}) {
  const choices: [string, string][] = [[ALL, all], ...options]
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger size="sm" className="max-w-full" aria-label={label}>
        <SelectValue>{(v: string | null) => choices.find(([choice]) => choice === v)?.[1] ?? all}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map(([choice, text]) => (
          <SelectItem key={choice} value={choice}>{text}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

// Sopra la coda: valgono su tutta la coda, sul server (issue #44).
export function ReviewFilterBar({ filters, onChange }: {
  filters: ReviewFilters
  onChange: (filters: ReviewFilters) => void
}) {
  // Anche i tracker spenti: la coda può avere ancora le loro proposte.
  const { data: trackers } = useTrackers()
  const set = (change: ReviewFilters) => onChange({ ...filters, ...change })
  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3">
      <div className="relative min-w-56 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filters.query ?? ''}
          onChange={(e) => set({ query: e.target.value })}
          placeholder={t('reseeding.searchPlaceholder')}
          aria-label={t('reseeding.searchPlaceholder')}
          className="pl-8"
        />
      </div>
      <FilterSelect
        label={t('reseeding.filterTracker')}
        all={t('reseeding.filterTrackerAll')}
        value={filters.tracker_id != null ? String(filters.tracker_id) : null}
        options={(trackers ?? []).map((tracker) => [String(tracker.id), tracker.label])}
        onChange={(v) => set({ tracker_id: v ? Number(v) : null })}
      />
      <FilterSelect
        label={t('reseeding.filterType')}
        all={t('reseeding.filterTypeAll')}
        value={filters.content_type ?? null}
        options={[['movie', t('reseeding.filterMovies')], ['tv', t('reseeding.filterTv')]]}
        onChange={(v) => set({ content_type: v as ReviewFilters['content_type'] })}
      />
      <FilterSelect
        label={t('reseeding.filterStatus')}
        all={t('reseeding.filterStatusAll')}
        value={filters.status ?? null}
        options={[
          ['recommended', t('reseeding.filterRecommended')],
          ['below_threshold', t('reseeding.filterBelowThreshold')],
        ]}
        onChange={(v) => set({ status: v as ReviewFilters['status'] })}
      />
      <FilterSelect
        label={t('reseeding.filterFormat')}
        all={t('reseeding.filterFormatAll')}
        value={filters.format ?? null}
        options={[['pack', t('reseeding.filterPacks')], ['single', t('reseeding.filterSingles')]]}
        onChange={(v) => set({ format: v as ReviewFilters['format'] })}
      />
      <FilterSelect
        label={t('reseeding.filterCrossSeed')}
        all={t('reseeding.filterCrossSeedAll')}
        value={filters.cross_seed != null ? String(filters.cross_seed) : null}
        options={[['true', t('reseeding.filterCrossSeedOnly')], ['false', t('reseeding.filterCrossSeedNone')]]}
        onChange={(v) => set({ cross_seed: v === null ? null : v === 'true' })}
      />
      {hasFilters(filters) && (
        <Button size="sm" variant="ghost" onClick={() => onChange({})}>
          <XIcon />
          {t('reseeding.filterReset')}
        </Button>
      )}
    </div>
  )
}
