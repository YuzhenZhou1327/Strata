import { CircleAlert, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function PageLoadError({
  title,
  detail,
  onRetry,
  className,
}: {
  title: string
  detail?: string | null
  onRetry: () => void
  className?: string
}) {
  return (
    <div role="alert" className={cn('flex flex-col items-center gap-2 px-5 py-14 text-center', className)}>
      <CircleAlert className="size-6 text-destructive" />
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
        无法读取本地数据，后端服务可能尚未就绪或暂时异常。请稍等片刻后重试。
      </p>
      {detail && <p className="max-w-md break-words text-xs text-muted-foreground/80">{detail}</p>}
      <Button className="mt-2" size="sm" variant="outline" onClick={onRetry}>
        <RefreshCw />重试
      </Button>
    </div>
  )
}
