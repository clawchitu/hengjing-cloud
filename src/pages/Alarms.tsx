// 主菜单「故障报警」（plan-v2 N3）：所有项目的报警，服务端分页。查询在 src/features/alarms。
// 列只放需求文档写的六项。数据范围由后端按账号限定，名下全部项目都显示（经销商账号 12/8 实测只返回自己名下的）。
// 筛选（负责人 12/9 定）：项目 ID、结束状态（全部 / 未结束）、开始时间。全部交给接口筛，口径见 features/alarms/filter.ts。
import { faMagnifyingGlass, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { bjTime } from '@/lib/bjTime'
import { AlarmFilters } from '../components/AlarmFilters'
import { Pager } from '../components/legacy'
import { ClipText, ListEmpty, ListError, ListLoading } from '../components/ListState'
import { useProjects } from '../data/org'
import { useSession } from '../data/session'
import { ALARMS_FORBIDDEN_TEXT, isOngoing, PAGE_SIZE, RANGE_ERROR, timeWindow, useAlarmFilter, useAlarmList, type AlarmFilter } from '../features/alarms'

/** 这页不筛选时：所有项目、不管结没结束、不限时间 */
const DEFAULTS: AlarmFilter = { code: '', ended: 'all', range: 'all', from: '', to: '' }

export default function Alarms() {
  // 换账号整页重来：筛选、页码和结果都不沿用
  const { userKey } = useSession()
  return <AlarmsPage key={userKey ?? ''} />
}

function AlarmsPage() {
  const fs = useAlarmFilter(DEFAULTS)
  const f = fs.filter
  // 名称和编号用项目列表对（比可见组织范围全：没进集成项目的项目也有报警）；对不上写「未知项目」，不显示内部 id
  const projects = useProjects()
  const byId = new Map(projects.data.map((p) => [p.id, p]))
  // 项目 ID → 内部 id：只在当前账号可见的项目里对，整个编号一样才算。对不上就不查询（不拿它去问接口，也就筛不到账号范围以外的项目）
  const hits = f.code ? projects.data.filter((p) => p.code === f.code) : []
  const win = timeWindow(f, fs.today)
  const block: { title: string; note?: string } | null =
    win === 'invalid' ? { title: RANGE_ERROR, note: '改一下起止日期，或点「重置」' }
      : !f.code || projects.status === 'loading' ? null
        : projects.status === 'error' ? { title: '项目列表读取失败，暂时不能按项目 ID 筛选', note: '稍后再试，或点「重置」' }
          : hits.length === 0 ? { title: `没有项目 ID 为「${f.code}」的项目`, note: '请输入完整的项目 ID；只能筛选当前账号可见的项目' }
            : hits.length > 1 ? { title: `有 ${hits.length} 个项目的项目 ID 都是「${f.code}」，无法按它筛选` }
              : null
  const waitingProjects = !!f.code && projects.status === 'loading'
  const q = useAlarmList(
    { projectId: hits.length === 1 ? hits[0].id : null, ongoing: f.ended === 'ongoing', window: win === 'invalid' ? null : win },
    { enabled: !block && !waitingProjects },
  )
  const d = block || waitingProjects ? undefined : q.data
  const staleText = d && q.stale ? `更新失败，显示的是 ${bjTime(q.updatedAt).slice(11)} 的数据` : ''
  if (q.status === 'forbidden') return (
    <div className="page">
      <div className="page-head"><div><h1>故障报警</h1></div></div>
      <div className="empty-fav" role="status"><b>{ALARMS_FORBIDDEN_TEXT}</b></div>
    </div>
  )
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>故障报警</h1><div className="sub">{block ? '未查询' : waitingProjects ? '正在加载…' : d ? <>{fs.isDefault ? '共' : '筛选出'} {d.total} 条{staleText && <><span className="sep">·</span><span className="orange" role="status">{staleText}</span></>}</> : q.status === 'error' ? '加载失败' : '正在加载…'}</div></div>
      </div>
      <Card pad={false} style={{ overflow: 'hidden' }}>
        <AlarmFilters state={fs} showProject error={win === 'invalid' ? RANGE_ERROR : undefined} />
        {block ? <ListEmpty icon={win === 'invalid' ? faTriangleExclamation : faMagnifyingGlass} title={block.title} note={block.note} />
          : q.status === 'error' && !waitingProjects ? <ListError text={q.errorText} onRetry={q.refetch} />
            : !d ? <ListLoading />
              : !d.rows.length ? (
                q.stale ? <ListEmpty icon={faTriangleExclamation} title={`更新失败，${bjTime(q.updatedAt).slice(11)} 时没有${fs.isDefault ? '' : '符合条件的'}报警`} />
                  : fs.isDefault ? <ListEmpty icon={faTriangleExclamation} title="暂无故障报警" />
                    : <ListEmpty icon={faMagnifyingGlass} title="没有符合条件的故障报警" note="换个筛选条件，或点「重置」看全部" />
              ) : (
                <div>
                  <Table className={`list-table${q.paging ? ' dim' : ''}`} aria-busy={q.paging}>
                    <colgroup><col className="c-name" /><col className="c-code" /><col className="c-device" /><col /><col className="c-time" /><col className="c-time" /></colgroup>
                    <TableHeader><TableRow><TableHead>项目名称</TableHead><TableHead>项目ID</TableHead><TableHead>设备信息</TableHead><TableHead>故障详情</TableHead><TableHead>开始时间</TableHead><TableHead>结束时间</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {d.rows.map((a) => {
                        const p = byId.get(a.projectId)
                        return (
                          <TableRow key={a.key} className={isOngoing(a) ? 'row-alert' : undefined}>
                            <TableCell style={{ fontWeight: 500 }}><ClipText text={p ? p.name || '—' : '未知项目'} /></TableCell>
                            <TableCell className="num">{p?.code || '—'}</TableCell>
                            <TableCell><ClipText text={a.device} /></TableCell>
                            <TableCell className="c-text">{a.content}</TableCell>
                            <TableCell className="num">{a.start === null ? '—' : bjTime(a.start)}</TableCell>
                            <TableCell className="num">{a.end === null ? <Badge variant="red">未结束</Badge> : bjTime(a.end)}</TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                  <Pager total={d.total} page={d.page} size={PAGE_SIZE} onPage={q.goPage} disabled={q.paging} label={<>共 {d.total} 条，显示 {(d.page - 1) * PAGE_SIZE + 1}-{(d.page - 1) * PAGE_SIZE + d.rows.length}</>} />
                </div>
              )}
      </Card>
    </div>
  )
}
