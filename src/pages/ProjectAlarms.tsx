// 项目数据「故障报警」（plan-v2 N5）：当前项目的故障。默认只看现在还存在的（未结束），和菜单角标「当前 N 条故障」是同一个口径；
// 筛选（负责人 12/9 定，和主菜单那页共用一套）：结束状态（未结束 / 全部）、开始时间。项目固定是当前项目，没有项目 ID 这一项。
// 报警存在后端、不经过控制屏，项目离线时也显示（Layout 的 NAV_PROJECT 里标了 offlineOk）。
import { faCircleCheck, faMagnifyingGlass, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { bjTime } from '@/lib/bjTime'
import { AlarmFilters } from '../components/AlarmFilters'
import { Pager } from '../components/legacy'
import { ClipText, ListEmpty, ListError, ListLoading } from '../components/ListState'
import { useCurrentProject } from '../data/org'
import { useSession } from '../data/session'
import { ALARMS_FORBIDDEN_TEXT, isOngoing, ONGOING_POLL_MS, PAGE_SIZE, RANGE_BLOCKED, RANGE_ERROR, timeWindow, useAlarmFilter, useAlarmList, type AlarmFilter } from '../features/alarms'

/** 这页不筛选时：只看未结束的、不限时间（加筛选之前这页就是这样，角标也是这个数） */
const DEFAULTS: AlarmFilter = { project: '', ended: 'ongoing', range: 'all', from: '', to: '' }

export default function ProjectAlarms() {
  const { userKey } = useSession()
  const { project } = useCurrentProject()
  // 没有可用项目时 Layout 显示空态，不会挂到这里
  if (!project) return null
  // 换项目、换账号整页重来：筛选、页码和结果都不沿用
  return <ProjectAlarmList key={`${userKey}|${project.id}`} projectId={project.id} online={project.online} />
}

function ProjectAlarmList({ projectId, online }: { projectId: string; online: boolean }) {
  const fs = useAlarmFilter(DEFAULTS)
  const f = fs.filter
  const win = timeWindow(f, fs.today)
  const invalid = win === 'invalid'
  const onlyOngoing = f.ended === 'ongoing'
  // 项目固定传当前项目；返回里出现别的项目的报警按读取失败处理（source.ts）。每 60 秒刷新
  const q = useAlarmList({ projectId, ongoing: onlyOngoing, window: invalid ? null : win }, { poll: ONGOING_POLL_MS, enabled: !invalid })
  const d = invalid ? undefined : q.data
  const at = bjTime(q.updatedAt).slice(11)
  const timed = !invalid && win !== null
  // 默认条件下文案和加筛选之前一样
  const what = onlyOngoing ? (timed ? '所选时间内开始、未结束的故障' : '未结束的故障') : timed ? '所选时间内开始的故障' : '全部故障'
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
            {invalid ? '未查询' : !d ? (q.status === 'error' ? '加载失败' : '正在加载…') : <>
              {what} {d.total} 条
              {/* 翻页途中 updatedAt 还没有值 */}
              {!q.paging && <><span className="sep">·</span>{q.stale ? <span className="orange" role="status">更新失败，显示的是 {at} 的数据</span> : <>更新于 <span className="num">{at}</span></>}</>}
            </>}
          </div>
        </div>
      </div>
      <Card pad={false} style={{ overflow: 'hidden' }}>
        <AlarmFilters state={fs} showProject={false} error={invalid ? RANGE_ERROR : undefined} />
        {invalid ? <ListEmpty icon={faTriangleExclamation} title={RANGE_BLOCKED} note="改一下起止日期，或点「重置」" />
          : q.status === 'error' ? <ListError text={q.errorText} onRetry={q.refetch} />
            : !d ? <ListLoading />
              : !d.rows.length ? (
                // 更新失败时旧结果说明不了现在，不给绿色的「没有故障」
                q.stale ? <ListEmpty icon={faTriangleExclamation} title={`更新失败，${at} 时没有${fs.isDefault ? '未结束的故障' : '符合条件的故障报警'}`} />
                  : fs.isDefault ? <ListEmpty good icon={faCircleCheck} title="当前没有未结束的故障" note={online ? undefined : '项目离线，离线期间的新故障可能还没上报'} />
                    : <ListEmpty icon={faMagnifyingGlass} title="没有符合条件的故障报警" note="换个筛选条件，或点「重置」回到未结束的故障" />
              ) : (
                <div>
                  <Table className={`list-table${q.paging ? ' dim' : ''}`} aria-busy={q.paging}>
                    <colgroup><col style={{ width: 300 }} /><col /><col className="c-time" />{!onlyOngoing && <col className="c-time" />}</colgroup>
                    <TableHeader><TableRow><TableHead>设备信息</TableHead><TableHead>故障详情</TableHead><TableHead>开始时间</TableHead>{!onlyOngoing && <TableHead>结束时间</TableHead>}</TableRow></TableHeader>
                    <TableBody>
                      {d.rows.map((a) => (
                        // 只看未结束时每一行都是未结束的，不再逐行标红；看全部时和主菜单那页一样标出未结束的
                        <TableRow key={a.key} className={!onlyOngoing && isOngoing(a) ? 'row-alert' : undefined}>
                          <TableCell><ClipText text={a.device} /></TableCell>
                          <TableCell className="c-text">{a.content}</TableCell>
                          <TableCell className="num">{a.start === null ? '—' : bjTime(a.start)}</TableCell>
                          {!onlyOngoing && <TableCell className="num">{a.end === null ? <Badge variant="red">未结束</Badge> : bjTime(a.end)}</TableCell>}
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
