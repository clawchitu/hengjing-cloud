// 项目数据「故障报警」（plan-v2 N5）：当前项目现在还存在的故障。「当前存在」的口径在 features/alarms/source.ts 的 fetchOngoing。
// 报警存在后端、不经过控制屏，项目离线时也显示（Layout 的 NAV_PROJECT 里标了 offlineOk）。
import { faCircleCheck, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { bjTime } from '@/lib/bjTime'
import { Pager } from '../components/legacy'
import { ClipText, ListEmpty, ListError, ListLoading } from '../components/ListState'
import { useCurrentProject } from '../data/org'
import { useSession } from '../data/session'
import { ALARMS_FORBIDDEN_TEXT, PAGE_SIZE, useOngoingAlarms } from '../features/alarms'

export default function ProjectAlarms() {
  const { userKey } = useSession()
  const { project } = useCurrentProject()
  // 没有可用项目时 Layout 显示空态，不会挂到这里
  if (!project) return null
  // 换项目、换账号整页重来：页码和结果都不沿用
  return <Ongoing key={`${userKey}|${project.id}`} projectId={project.id} online={project.online} />
}

function Ongoing({ projectId, online }: { projectId: string; online: boolean }) {
  const q = useOngoingAlarms(projectId)
  const d = q.data
  const at = bjTime(q.updatedAt).slice(11)
  if (q.status === 'forbidden') return (
    <div className="page">
      <div className="page-head"><div><h1>故障报警</h1></div></div>
      <div className="empty-fav" role="status"><b>{ALARMS_FORBIDDEN_TEXT}</b></div>
    </div>
  )
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>故障报警</h1>
          <div className="sub">
            当前项目<span className="sep">·</span>
            {!d ? (q.status === 'error' ? '加载失败' : '正在加载…') : <>
              未结束的故障 {d.total} 条
              {/* 翻页途中 updatedAt 还没有值 */}
              {!q.paging && <><span className="sep">·</span>{q.stale ? <span className="orange" role="status">更新失败，显示的是 {at} 的数据</span> : <>更新于 <span className="num">{at}</span></>}</>}
            </>}
          </div>
        </div>
      </div>
      <Card pad={false} style={{ overflow: 'hidden' }}>
        {q.status === 'error' ? <ListError text={q.errorText} onRetry={q.refetch} />
          : !d ? <ListLoading />
            : !d.rows.length ? (
              // 更新失败时旧结果说明不了现在，不给绿色的「没有故障」
              q.stale
                ? <ListEmpty icon={faTriangleExclamation} title={`更新失败，${at} 时没有未结束的故障`} />
                : <ListEmpty good icon={faCircleCheck} title="当前没有未结束的故障" note={online ? undefined : '项目离线，离线期间的新故障可能还没上报'} />
            ) : (
              <div>
                <Table className={`list-table${q.paging ? ' dim' : ''}`} aria-busy={q.paging}>
                  <colgroup><col style={{ width: 300 }} /><col /><col className="c-time" /></colgroup>
                  <TableHeader><TableRow><TableHead>设备信息</TableHead><TableHead>故障详情</TableHead><TableHead>开始时间</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {d.rows.map((a) => (
                      <TableRow key={a.key}>
                        <TableCell><ClipText text={a.device} /></TableCell>
                        <TableCell className="c-text">{a.content}</TableCell>
                        <TableCell className="num">{a.start === null ? '—' : bjTime(a.start)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {d.total > PAGE_SIZE && (
                  <Pager total={d.total} page={d.page} size={PAGE_SIZE} onPage={q.goPage} disabled={q.paging}
                    label={<>共 {d.total} 条，显示 {(d.page - 1) * PAGE_SIZE + 1}-{(d.page - 1) * PAGE_SIZE + d.rows.length}</>} />
                )}
              </div>
            )}
      </Card>
    </div>
  )
}
