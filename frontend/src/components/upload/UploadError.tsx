import { ChevronRightIcon, CircleAlertIcon } from 'lucide-react'

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { t } from '@/lib/i18n'
import { errorHelp, errorMessage, errorTechnicalDetail, type UploadErrorInfo } from '@/lib/upload'
import { cn } from '@/lib/utils'

// Un errore dell'upload, ovunque lo si mostri: sempre una frase (mai il
// codice nudo), e sotto, da aprire, cosa significa, cosa fare e il
// dettaglio tecnico, così non serve andare nei log per capire.
export function UploadError({ error, className }: { error: UploadErrorInfo; className?: string }) {
  const detail = errorTechnicalDetail(error)
  return (
    <div className={cn('grid min-w-0 gap-1 text-xs', className)}>
      <p className="flex items-start gap-1.5 text-red-600 dark:text-red-400">
        <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words">{errorMessage(error)}</span>
      </p>
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1 text-muted-foreground underline underline-offset-2 hover:text-foreground">
          <ChevronRightIcon className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
          {t('upload.error.helpToggle')}
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1.5 grid gap-1.5 rounded-md bg-muted/50 p-2 text-muted-foreground">
          <p>{errorHelp(error)}</p>
          {detail && (
            <div className="grid gap-0.5">
              <span className="font-medium">{t('upload.error.technical')}</span>
              <pre className="font-mono break-all whitespace-pre-wrap">{detail}</pre>
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
