// 列表页表格区域的加载、失败、空三种状态（.empty-fav），和超出省略、悬停看全文的单元格文字。两处故障报警和操作日志用。
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { faSpinner, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Icon } from './legacy'

export function ListLoading() {
  return <div className="empty-fav list-state" role="status"><Icon icon={faSpinner} spin /><b>正在加载…</b></div>
}
export function ListError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <div className="empty-fav list-state" role="alert"><Icon icon={faTriangleExclamation} /><b>加载失败</b><small>{text}</small><Button variant="link" onClick={onRetry}>重试</Button></div>
}
export function ListEmpty({ icon, title, note, good }: { icon: IconDefinition; title: string; note?: string; good?: boolean }) {
  return <div className={'empty-fav list-state' + (good ? ' good' : '')} role="status"><Icon icon={icon} /><b>{title}</b>{note && <small>{note}</small>}</div>
}
export function ClipText({ text }: { text: string }) {
  return <Tooltip><TooltipTrigger asChild><span className="clip">{text}</span></TooltipTrigger><TooltipContent>{text}</TooltipContent></Tooltip>
}
