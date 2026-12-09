// 主菜单「操作日志」（plan-v2 N4，界面按 docs/plan-v2-界面设计.md 第 4 节）。
// 列表、分页，和按项目筛（负责人 12/9 加，后端建议做成选择：可搜索的项目下拉，选中即查；和故障报警页同一个组件）。其他筛选不做（负责人 12/8）。
// 数据范围由后端按当前账号决定。服务端分页，每页 20 条，按后端返回的顺序显示。
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { faClockRotateLeft, faLock, faMagnifyingGlass, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { Icon, Pager } from '../components/legacy'
import { ListEmpty, ListError, ListLoading } from '../components/ListState'
import { ProjectPick } from '../components/ProjectPick'
import { useScopedProjectId } from '../components/projectScope'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useProjects } from '../data/org/hooks'
import { useSession } from '../data/session'
import { LOGS_FORBIDDEN_TEXT, useOperateLogs } from '../features/operateLogs/hooks'
import { LOG_FOLD_AT, LOG_PAGE_SIZE, LOGS_TEXT, type LogItem, type LogResult, type LogRow } from '../features/operateLogs/model'

const RESULT: Record<LogResult, { variant: 'green' | 'red' | 'gray'; label: string }> = {
  ok: { variant: 'green', label: '成功' },
  fail: { variant: 'red', label: '失败' },
  unknown: { variant: 'gray', label: '未知' },
}
/** 一条记录里的各个操作：内容和结果两列同一个网格，长文字换行后结果仍和它那一条的第一行对齐 */
function Items({ items }: { items: LogItem[] }) {
  const [open, setOpen] = useState(false)
  if (!items.length) return <span className="faint">—</span>
  const shown = open ? items : items.slice(0, LOG_FOLD_AT)
  const hidden = items.slice(shown.length)
  const hiddenFails = hidden.filter((i) => i.result === 'fail').length
  return (
    <div className="logs-items">
      {shown.map((it, i) => (
        // 同一条记录里的操作没有自己的 id，顺序不变，用序号
        <ItemRow key={i} it={it} />
      ))}
      {hidden.length > 0 && (
        <div className="logs-more"><Button variant="link" onClick={() => setOpen(true)}>展开其余 {hidden.length} 条{hiddenFails > 0 && `（含 ${hiddenFails} 条失败）`}</Button></div>
      )}
    </div>
  )
}
function ItemRow({ it }: { it: LogItem }) {
  const r = RESULT[it.result]
  return (
    <>
      <div>
        {/* 原样显示：连续空格和换行不折叠（.logs-text 是 pre-wrap） */}
        {it.text.trim() ? <span className="logs-text">{it.text}</span> : <span className="faint">—</span>}
        {it.result === 'fail' && <span className="reason">{it.failReason || LOGS_TEXT.noReason}</span>}
      </div>
      <div><Badge variant={r.variant}>{r.label}</Badge></div>
    </>
  )
}

export default function Logs() {
  // 换账号整页重来：所选项目、页码和结果都不沿用（外层换账号时也会重新挂载，这里是双保险）
  const { userKey } = useSession()
  return <LogsPage key={userKey ?? ''} />
}

function LogsPage() {
  const [page, setPage] = useState(1)
  // 选中的项目（内部 id，只从组织范围的下拉里来）；'' = 不按项目查
  const [project, setProject] = useState('')
  const projectId = useScopedProjectId(project)
  const logs = useOperateLogs(page, projectId)
  const projects = useProjects()
  const byId = useMemo(() => new Map(projects.data.map((p) => [p.id, p])), [projects.data])
  const total = logs.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / LOG_PAGE_SIZE))
  // 翻到某一页后数据变少、这一页已经不存在：退回最后一页
  const settled = logs.status === 'success' && logs.current
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 页码要跟着服务端的总数收回来，只在总数变少时发生
  useEffect(() => { if (settled && page > pages) setPage(pages) }, [settled, page, pages])
  // 换了项目（包括 ×、「全部项目」、「重置」）：回到第 1 页
  const choose = (id: string) => { if (id !== project) { setProject(id); setPage(1) } }
  // 组织范围刷新后所选项目不在了：清掉选择、回到第 1 页（查询本来就不会带它，见 projectScope.ts）
  const dropped = !!project && projectId === null
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 只在组织范围刷新、所选项目不在了时发生一次
  useEffect(() => { if (dropped) { setProject(''); setPage(1) } }, [dropped])

  const head = (sub: string, action = true) => (
    <div className="page-head">
      <div><h1>操作日志</h1><div className="sub">{sub}</div></div>
      {action && <div className="actions"><Button onClick={logs.refetch} disabled={logs.fetching}><Icon icon={faRotateRight} spin={logs.fetching} />刷新</Button></div>}
    </div>
  )
  if (logs.status === 'forbidden') return (
    <div className="page">{head('当前账号可见范围内的操作记录', false)}
      <Card><div className="empty-fav" role="status"><Icon icon={faLock} /><b>{LOGS_FORBIDDEN_TEXT}</b><small>如需使用，请联系管理员开通</small></div></Card>
    </div>
  )

  const rows = logs.data?.rows ?? []
  const filtered = projectId !== null
  const filters = (
    <div className="filters list-filters" role="search" aria-label="筛选操作日志">
      <ProjectPick value={project} onChange={choose} />
      {filtered && <Button variant="link" onClick={() => choose('')}>重置</Button>}
    </div>
  )
  const card = (body: ReactNode) => <Card pad={false} style={{ overflow: 'hidden' }}>{filters}{body}</Card>
  if (logs.status === 'loading') return <div className="page">{head(LOGS_TEXT.loading, false)}{card(<ListLoading />)}</div>
  if (logs.status === 'error') return <div className="page">{head(LOGS_TEXT.failed)}{card(<ListError text={logs.errorText || LOGS_TEXT.retryNote} onRetry={logs.refetch} />)}</div>

  const count = `${filtered ? '筛选出' : '共'} ${total} 条`
  // 总数为 0 才是「暂无」；总数不为 0 但这一页是空的（后端少回了）照样画表格和分页，用户还能翻去别的页
  if (!rows.length && logs.current && total === 0) return (
    <div className="page">{head(count)}{card(filtered
      ? <ListEmpty icon={faMagnifyingGlass} title="没有符合条件的操作日志" note="换个项目，或点「重置」看全部" />
      : <ListEmpty icon={faClockRotateLeft} title={LOGS_TEXT.empty} note={LOGS_TEXT.emptyNote} />)}</div>
  )

  // 翻页中（还在显示上一页）：表格调淡、分页禁用，不换成转圈
  const turning = !logs.current
  const from = total ? (page - 1) * LOG_PAGE_SIZE + 1 : 0
  const to = Math.min(page * LOG_PAGE_SIZE, total)
  return (
    <div className="page">
      {head(count)}
      {card(<>
        <Table className={`logs-table${turning ? ' dim' : ''}`} aria-busy={turning}>
          <colgroup><col style={{ width: 186 }} /><col style={{ width: 118 }} /><col style={{ width: 220 }} /><col /></colgroup>
          <TableHeader><TableRow>
            <TableHead>操作时间</TableHead><TableHead>操作人</TableHead><TableHead>对应项目</TableHead>
            <TableHead><div className="logs-items"><span>操作内容</span><span>返回结果</span></div></TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => <Row key={r.id} r={r} project={byId.get(r.projectId)} />)}
            {!rows.length && !turning && <TableRow><TableCell colSpan={4} className="faint" style={{ textAlign: 'center' }}>{LOGS_TEXT.emptyPage}</TableCell></TableRow>}
          </TableBody>
        </Table>
        <Pager total={total} page={page} size={LOG_PAGE_SIZE} onPage={setPage} disabled={turning}
          label={<>共 <b className="num" style={{ color: 'var(--text-2)' }}>{total}</b> 条，显示 <span className="num">{turning ? '…' : rows.length ? `${from}-${to}` : '0'}</span></>} />
      </>)}
    </div>
  )
}

function Row({ r, project }: { r: LogRow; project: { name: string; code: string } | undefined }) {
  return (
    <TableRow className={r.hasFail ? 'has-fail' : undefined}>
      <TableCell className="num">{r.time ?? <span className="faint">—</span>}</TableCell>
      <TableCell><div className="logs-ellipsis" title={r.userName || undefined}>{r.userName || <span className="faint">—</span>}</div></TableCell>
      <TableCell className="logs-project">
        {project
          ? <><b className="logs-ellipsis" title={project.name}>{project.name}</b><small className="num faint">{project.code}</small></>
          : <b className="faint">{LOGS_TEXT.unknownProject}</b>}
      </TableCell>
      <TableCell><Items items={r.items} /></TableCell>
    </TableRow>
  )
}
