// 「选择项目」：故障报警（主菜单）和操作日志两页共用的项目筛选（负责人 12/9 按后端建议改：长编号难输，做成选择）。
// - 选项是当前账号的组织范围里的项目（集成项目里的项目，和侧栏项目切换同一份；经销商账号只有它有权限的）。
//   下拉里显示「名称 + 编号」，选中后查询传内部 id。后端按单个 project_id 查询时不做集成项目过滤，
//   只从这份列表里选就保证了只传集成项目（12/9 后端确认）。
// - 弹层里可以输入：按名称或编号的一部分在这份列表里过滤（前端过滤，不是后端模糊查）。选中即生效，不用再点按钮。
// - 第一项「全部项目」，选中项目后触发器右边有 ×，都回到不按项目查；页面上的「重置」同样。
// - 键盘和读屏行为同经销商选择（DealerSelect.tsx 开头的说明）：打开后焦点在搜索框，上下键移动高亮、回车选中，
//   Esc / Tab 关闭并把焦点还给触发器（列表刷新失败时，搜索框按 Tab 先到「重试」，再按 Tab 才关闭）。
// - 组织范围读不到时页面根本不挂上来（OrgGate 显示整页的加载 / 失败和重试），所以这里不用另外处理「列表还在读 / 读取失败」；
//   后台刷新失败时沿用上一份列表。
import { useId, useRef, useState } from 'react'
import { faMagnifyingGlass, faXmark } from '@fortawesome/free-solid-svg-icons'
import { Command, CommandEmpty, CommandItem, CommandList } from '@/components/ui/command'
import { AfterRender, itemById } from '@/components/ui/command-sync'
import { InputGroup, InputGroupInput } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { selectArrow } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useOrgScope, type Project } from '../data/org'
import { Icon } from './legacy'
import { OrgHint } from './ProjectSwitch'

/** 「全部项目」这一项的值（项目 id 不会是这个） */
const ALL = '__all__'
/** 一次最多画这么多条命中，再多提示继续输入（列表再长也不卡） */
const PICK_LIMIT = 200

const matchProject = (p: Project, q: string) => {
  const s = q.trim().toLowerCase()
  return !s || p.name.toLowerCase().includes(s) || p.code.toLowerCase().includes(s)
}

export function ProjectPick({ value, onChange }: {
  /** 选中的项目内部 id；'' = 全部项目 */
  value: string
  onChange: (id: string) => void
}) {
  const scope = useOrgScope()
  const list = scope.data.projects
  const cur = value ? list.find((p) => p.id === value) : undefined
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hl, setHl] = useState('')
  const [listId, setListId] = useState<string>()
  const [itemId, setItemId] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentId = useId()
  const labelId = useId()
  const valueId = useId()
  const scrolled = useRef('')
  const matched = list.filter((p) => matchProject(p, q))
  const showAll = !q.trim()
  // 没输入时当前项目一定在画出来的列表里（排在上限之后也挪到最前），打开时的高亮才落得到它身上
  const first = matched.slice(0, PICK_LIMIT)
  const hits = showAll && cur && !first.includes(cur) ? [cur, ...first.slice(0, PICK_LIMIT - 1)] : first
  const more = matched.length - hits.length

  const show = () => { scrolled.current = ''; setQ(''); setHl(cur ? cur.id : ALL); setOpen(true) }
  const pick = (id: string) => { setOpen(false); if (id !== value) onChange(id) }
  const clear = () => { onChange(''); triggerRef.current?.focus() }
  const sync = () => {
    const c = document.getElementById(contentId)
    setListId(c?.querySelector('[cmdk-list]')?.id)
    setItemId(hl ? itemById(c, hl)?.id : undefined)
    if (hl && scrolled.current !== hl) { itemById(c, hl)?.scrollIntoView({ block: 'nearest' }); scrolled.current = hl }
  }

  return (
    <div className="project-pick">
      <span id={labelId} className="sr-only">项目</span>
      <Popover open={open} onOpenChange={(o) => (o ? show() : setOpen(false))}>
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-labelledby={`${labelId} ${valueId}`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!open) show() }
            }}
            className={cn(
              'flex h-9 w-full cursor-pointer items-center rounded-md border border-border bg-white pl-3 text-left text-foreground',
              cur ? 'pr-[52px]' : 'pr-[30px]',
              selectArrow,
            )}
          >
            <span id={valueId} className="min-w-0 grow truncate">
              {cur ? <>{cur.name || '—'} <span className="project-pick-code">{cur.code}</span></> : <span className="text-faint">全部项目</span>}
            </span>
          </button>
        </PopoverTrigger>
        {cur && <button type="button" className="project-pick-clear" aria-label="清除所选项目" onClick={clear}><Icon icon={faXmark} /></button>}
        <PopoverContent
          id={contentId}
          aria-label="选择项目"
          align="start"
          onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus() }}
          className="flex max-h-[min(380px,var(--radix-popover-content-available-height))] w-[340px] flex-col rounded-lg border border-border p-1.5 text-[13px] shadow-pop"
        >
          <Command
            shouldFilter={false}
            value={hl}
            onValueChange={setHl}
            className="flex min-h-0 flex-col"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              // 没有键盘高亮时回车选第一条命中（没输入时是「全部项目」）
              if (e.key === 'Enter' && !hl) { e.preventDefault(); const first = showAll ? ALL : hits[0]?.id; if (first) pick(first === ALL ? '' : first) }
              if (e.key === 'Tab') {
                e.preventDefault()
                // Tab 由这里接管，不再往上传给弹层自带的焦点循环
                e.stopPropagation()
                // 刷新失败时有「重试」：从搜索框按 Tab 先到它（键盘也能重试），再按 Tab 才关闭
                const retry = document.getElementById(contentId)?.querySelector<HTMLElement>('[data-org-retry]')
                if (retry && !e.shiftKey && document.activeElement === inputRef.current) retry.focus()
                else setOpen(false)
              }
            }}
          >
            <InputGroup className="mb-1.5 shrink-0 px-2.5">
              <Icon icon={faMagnifyingGlass} />
              <InputGroupInput
                ref={inputRef}
                className="min-w-0 text-foreground"
                placeholder="输入项目名称或项目 ID 筛选"
                role="combobox"
                aria-label="查找项目"
                aria-autocomplete="list"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={itemId}
                value={q}
                onChange={(e) => { const v = e.target.value; setQ(v); setHl(v.trim() ? list.find((p) => matchProject(p, v))?.id ?? '' : ALL) }}
                onKeyDown={(e) => { if (e.key === 'Home' || e.key === 'End') e.stopPropagation() }}
              />
            </InputGroup>
            <CommandList label="可选项目" className="min-h-0 overflow-y-auto">
              {showAll && (
                <CommandItem value={ALL} onSelect={() => pick('')} data-current={!cur || undefined}
                  className={cn('rounded-[7px]', !cur ? 'bg-primary-soft font-semibold text-primary' : 'text-foreground hover:bg-background')}>
                  全部项目
                </CommandItem>
              )}
              {hits.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  onSelect={() => pick(p.id)}
                  data-current={p.id === value || undefined}
                  className={cn('gap-3 rounded-[7px]', p.id === value ? 'bg-primary-soft font-semibold text-primary' : 'text-foreground hover:bg-background')}
                >
                  <span className="min-w-0 grow truncate">{p.name || '—'}</span>
                  <small className="num shrink-0 text-[11.5px] font-normal text-faint">{p.code}</small>
                </CommandItem>
              ))}
              <CommandEmpty className="px-2.5 py-3 text-[12.5px] text-muted-foreground">没有名称或项目 ID 包含「{q.trim()}」的项目</CommandEmpty>
              <AfterRender run={sync} />
            </CommandList>
            <div aria-live="polite" className="shrink-0 empty:hidden">
              {more > 0 && <div className="px-2.5 pt-2 pb-1 text-[12px] text-faint">还有 {more} 个项目没列出，请输入更多文字缩小范围</div>}
            </div>
            {/* 组织范围后台刷新失败：列表沿用上一份，这里说一声并给重试（第一次就读不到时 OrgGate 整页处理）。
                和项目切换菜单、顶栏搜索同一个提示组件 */}
            {/* 重试成功后提示连同按钮消失：焦点先挪回搜索框，免得掉到页面上、键盘就操作不了下拉了 */}
            {scope.staleError && <OrgHint text="项目列表刷新失败，显示的是上次读到的" onRetry={() => { inputRef.current?.focus(); scope.refetch() }} />}
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
