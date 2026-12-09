// 两处「故障报警」页共用的筛选条（表格上方）。条件怎么变成接口参数见 features/alarms/filter.ts。
// 主菜单那页有三项：项目 ID、结束状态、开始时间；项目内那页固定是当前项目，没有项目 ID 这一项。
// 下拉和日期一改就生效；项目 ID 是打字的，点「搜索」或回车才生效（和操作日志页同一个组件 ProjectCodeSearch）。
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { ENDED_LABEL, RANGE_LABEL, type EndedFilter, type RangeKind } from '../features/alarms/filter'
import type { AlarmFilterState } from '../features/alarms/hooks'
import { ProjectCodeSearch } from './ProjectCodeSearch'

const ERROR_ID = 'alarm-filter-error'
const ENDED = Object.keys(ENDED_LABEL) as EndedFilter[]
const RANGES = Object.keys(RANGE_LABEL) as RangeKind[]
const endedText = (k: EndedFilter) => `结束状态：${ENDED_LABEL[k]}`
const rangeText = (k: RangeKind) => `开始时间：${RANGE_LABEL[k]}`

export function AlarmFilters({ state, showProject, error }: { state: AlarmFilterState; showProject: boolean; /** 条件有问题（比如起晚于止），显示在筛选条里 */ error?: string }) {
  const { filter: f, set } = state
  // 点「重置」时连同项目 ID 输入框里没提交的字一起清掉（已生效的值可能本来就是空的，靠值变化清不掉）
  const [gen, setGen] = useState(0)
  return (
    <div className="filters alarm-filters" role="search" aria-label="筛选故障报警">
      {showProject && <ProjectCodeSearch key={gen} value={f.code} onSearch={(code) => { if (code !== f.code) set({ code }) }} />}
      <Select value={f.ended} onValueChange={(v) => set({ ended: v as EndedFilter })}>
        <SelectTrigger aria-label="结束状态" sizer={ENDED.map(endedText)} />
        <SelectContent>{ENDED.map((k) => <SelectItem key={k} value={k}>{endedText(k)}</SelectItem>)}</SelectContent>
      </Select>
      <Select value={f.range} onValueChange={(v) => set({ range: v as RangeKind })}>
        <SelectTrigger aria-label="开始时间" sizer={RANGES.map(rangeText)} />
        <SelectContent>{RANGES.map((k) => <SelectItem key={k} value={k}>{rangeText(k)}</SelectItem>)}</SelectContent>
      </Select>
      {f.range === 'custom' && (
        <span className="alarm-range">
          <Input type="date" aria-label="开始日期" value={f.from} max={f.to || undefined} aria-invalid={!!error} aria-describedby={error ? ERROR_ID : undefined} onChange={(e) => set({ from: e.target.value })} />
          <span className="faint">至</span>
          <Input type="date" aria-label="结束日期" value={f.to} min={f.from || undefined} aria-invalid={!!error} aria-describedby={error ? ERROR_ID : undefined} onChange={(e) => set({ to: e.target.value })} />
        </span>
      )}
      {!state.isDefault && <Button variant="link" onClick={() => { setGen((g) => g + 1); state.reset() }}>重置</Button>}
      {error && <span id={ERROR_ID} className="orange alarm-filter-error" role="alert">{error}</span>}
    </div>
  )
}
