// 「项目 ID」检索：故障报警（主菜单）和操作日志两页共用（负责人 12/9：输入完整的项目 ID，点「搜索」）。
// - 输入框 + 「搜索」按钮；回车等于点「搜索」。敲字途中、离开输入框都不查。
// - 输入框里有字时右边有 ×：清掉输入；已经按某个项目查着的，同时回到不按项目查。
// - 后端只认完整的内部 id、不支持模糊匹配，所以用户填的编号要先换成内部 id，见 projectCode.ts 的 useProjectCode。
import { useRef, useState } from 'react'
import { faMagnifyingGlass, faXmark } from '@fortawesome/free-solid-svg-icons'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupInput } from '@/components/ui/input'
import { Icon } from './legacy'

export function ProjectCodeSearch({ value, onSearch }: {
  /** 已生效的编号（'' = 不按项目查） */
  value: string
  /** 点「搜索」、回车、点 × 时调用，参数已去掉首尾空格 */
  onSearch: (code: string) => void
}) {
  const [draft, setDraft] = useState(value)
  // 已生效的值从外面变了（点了「重置」、换了账号）：输入框跟着变，没提交的字丢掉
  const [seen, setSeen] = useState(value)
  if (seen !== value) { setSeen(value); setDraft(value) }
  const input = useRef<HTMLInputElement>(null)
  // × 点完自己会消失：焦点放回输入框，键盘用户不用从头 Tab
  const clear = () => { setDraft(''); input.current?.focus(); if (value) onSearch('') }
  return (
    <form className="code-search" onSubmit={(e) => { e.preventDefault(); onSearch(draft.trim()) }}>
      <InputGroup className="code-search-box">
        <Icon icon={faMagnifyingGlass} />
        <InputGroupInput ref={input} className="min-w-0 text-foreground" aria-label="项目 ID" placeholder="输入完整的项目 ID" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={64}
          value={draft} onChange={(e) => setDraft(e.target.value)} />
        {draft && <button type="button" className="code-search-clear" aria-label="清空项目 ID" onClick={clear}><Icon icon={faXmark} /></button>}
      </InputGroup>
      <Button type="submit">搜索</Button>
    </form>
  )
}
