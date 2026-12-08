// 主菜单「故障报警」（plan-v2 N3）：所有项目的报警，服务端分页。查询在 src/features/alarms。
// 列只放需求文档写的六项，没有筛选（负责人 12/8 定的口径）。后端返回什么显示什么：经销商账号的范围由后端限定（plan-v2 A4 ③）。
import { useState } from 'react'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { bjTime } from '@/lib/bjTime'
import { Pager } from '../components/legacy'
import { ClipText, ListEmpty, ListError, ListLoading } from '../components/ListState'
import { useProjects } from '../data/org'
import { useSession } from '../data/session'
import { ALARMS_FORBIDDEN_TEXT, isOngoing, PAGE_SIZE, useAlarms } from '../features/alarms'

export default function Alarms() {
  // 换账号整页重来：页码和结果都不沿用
  const { userKey } = useSession()
  return <AlarmsPage key={userKey ?? ''} />
}

function AlarmsPage() {
  const [page, setPage] = useState(1)
  const q = useAlarms(page)
  const d = q.data
  // 名称和编号用项目列表对（比可见组织范围全：没进集成项目的项目也有报警）；对不上写「未知项目」，不显示内部 id
  const byId = new Map(useProjects().data.map((p) => [p.id, p]))
  if (q.status === 'forbidden') return (
    <div className="page">
      <div className="page-head"><div><h1>故障报警</h1></div></div>
      <div className="empty-fav" role="status"><b>{ALARMS_FORBIDDEN_TEXT}</b></div>
    </div>
  )
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>故障报警</h1><div className="sub">{d ? `共 ${d.total} 条` : q.status === 'error' ? '加载失败' : '正在加载…'}</div></div>
      </div>
      <Card pad={false}>
        {q.status === 'error' ? <ListError text={q.errorText} onRetry={q.refetch} />
          : !d ? <ListLoading />
            : !d.rows.length ? <ListEmpty icon={faTriangleExclamation} title="暂无故障报警" />
              : (
                <div className={q.paging ? 'list-paging' : undefined} aria-busy={q.paging}>
                  <Table className="list-table">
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
                  <Pager total={d.total} page={d.page} size={PAGE_SIZE} onPage={setPage} disabled={q.paging} label={<>共 {d.total} 条，显示 {(d.page - 1) * PAGE_SIZE + 1}-{(d.page - 1) * PAGE_SIZE + d.rows.length}</>} />
                </div>
              )}
      </Card>
    </div>
  )
}
