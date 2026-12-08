// 统一控制：对同一集成项目里选中的在线项目批量下发（一次 unified-ctrls-send 带全部已选项目，src/features/unified/batch.ts）。
// 「最近一次执行结果」直接显示后端的执行记录（12/8 需求，docs/plan-v2.md 4.2）：进页面查当前账号最近一批；下发后按批次号轮询到
// 没有「等待中」或满 35 秒。状态只有后端的四种：等待中、成功、失败、超时；失败和超时在状态下面显示记录里的原因。前端不读设备状态去判断结果。
// 确认弹窗在本组件里用 useConfirm() 取（分工第 7 条）；写入口拿到的是整个 Project（见 batch.ts）。
// app_code 为 12 时房间温度设定不可用（房间开关仍可用；8 按 1 处理，后端 12/8）。
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { faMagnifyingGlass, faCircleInfo, faLayerGroup, faChevronDown, faChevronUp, faPowerOff, faWandMagicSparkles, faSnowflake, faSun, faDropletSlash, faWind, faRobot, faMinus, faDoorOpen, faTemperatureHalf, faPaperPlane, faTriangleExclamation, faSpinner } from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { Icon } from '../components/legacy'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { Slider } from '@/components/ui/slider'
import { Checkbox } from '@/components/ui/checkbox'
import { InputGroup, InputGroupInput } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useApp } from '../app/store'
import { useConfirm } from '../app/feedback'
import { orgSource, projectsInGroup, useDealerPick, useDealers } from '../data/org'
import { useSession } from '../data/session'
import { DealersError } from '../components/DealersError'
import { useQuery } from '@tanstack/react-query'
import { isMockMode } from '../api/config'
import { getCurrentUserId } from '../api/auth'
import { ApiError } from '../api/errors'
import { MODE_UNCHANGED } from '../api/ctrl'
import { WRITE_RECHECK_TEXT } from '../api/http'
import { jwtSub, readTokens } from '../api/tokens'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '../api/gen/ctrl200_pb.js'
import * as api from '../api'
import { lockOf, lockVersion, subscribe as subscribeLock } from '../api/writeLock'
import { seqNames } from '@/lib/seqNames'
import { RANGE_HINT } from '../data/constants'
import {
  clampTemp, fetchLatestBatch, LOCK_BUSY_TEXT, otherAccountText, RECORD_EVERY_MS, lockTargetOf, MODE_OPTIONS, resolveTempRange, RESULT_LABEL, resultLabel, TEXT, tempAvailability, unifiedAppCode, useUnifiedBatch,
  type RecordResult, type RecordRow, type UnifiedDraft,
} from '../features/unified'

type Tri = '开启' | '关闭' | '不变'
type RoomTri = '全部开启' | '全部关闭' | '不变'

const MODE_ICON: Partial<Record<Mode, [IconDefinition, string]>> = {
  [Mode.OPERATION_MODE_SUMMER]: [faSnowflake, '#0891b2'],
  [Mode.OPERATION_MODE_WINTER]: [faSun, '#f97316'],
  [Mode.OPERATION_MODE_DEHUMIDIFY]: [faDropletSlash, '#10b981'],
  [Mode.OPERATION_MODE_VENTILATION]: [faWind, '#0ea5e9'],
  [Mode.OPERATION_MODE_AUTO]: [faRobot, '#8b5cf6'],
}
const MODES: Array<{ value: Mode; label: string }> = [...MODE_OPTIONS, { value: MODE_UNCHANGED, label: TEXT.unchanged }]

/** 执行记录状态的徽标颜色（认不出的状态照原值显示，灰色） */
const RESULT_VARIANT: Record<RecordResult, 'green' | 'red' | 'orange' | 'gray'> = { pending: 'gray', success: 'green', failure: 'red', timeout: 'orange', unknown: 'gray' }

/** 旧版本存在本标签页里的「最近一次结果」（前端自己核对出来的结论）：不再读取，启动时清掉（docs/plan-v2.md 4.1 第 6 条） */
const OLD_LAST_PREFIX = 'hjc-unified-last:'
export function clearOldLastResults(): void {
  try {
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); if (k?.startsWith(OLD_LAST_PREFIX)) keys.push(k) }
    for (const k of keys) sessionStorage.removeItem(k)
  } catch { /* 存储不可用：没有可清的 */ }
}

/** 查执行记录用的操作人：/me 的 user id，没有就用令牌的 sub；演示模式用演示账号名。取不到就不查 */
export function recordOperator(mock: boolean, username: string): string {
  return mock ? username : getCurrentUserId() || jwtSub(readTokens()?.accessToken) || ''
}

export default function Control() {
  const { toast, scope, user } = useApp()
  // 在真正发起下发的组件里取 confirm（分工第 7 条）：本组件卸载、换路由、换项目时确认自动失效
  const confirm = useConfirm()
  const session = useSession()
  const isAdmin = user.role === 'admin'
  const { projects } = scope
  const mock = isMockMode()
  const [dealerId, setDealerId] = useDealerPick(scope.dealers)
  const dealersQ = useDealers()
  const groups = isAdmin ? scope.groups.filter((g) => g.dealerId === dealerId) : scope.groups
  const [gidRaw, setGid] = useState('')
  const gid = groups.some((g) => g.id === gidRaw) ? gidRaw : groups[0]?.id ?? ''
  const [pq, setPq] = useState('')
  // 按 Group.projectIds 判断归属：一个项目可能属于多个集成项目
  const inGroup = projectsInGroup(groups.find((g) => g.id === gid), projects)
  const groupNames = seqNames(groups, (g) => g.name, (g) => g.id)
  const pickNames = seqNames(inGroup, (p) => p.name, (p) => p.id)
  const ps = inGroup.filter((p) => !pq.trim() || (p.name + p.code).toLowerCase().includes(pq.trim().toLowerCase()))
  const [pickedRaw, setPicked] = useState<string[]>(() => (__HJC_MOCK__ && mock ? ['PRJ-10241', 'PRJ-10242', 'PRJ-10243', 'PRJ-10245'] : []))
  const picked = pickedRaw.filter((id) => inGroup.some((p) => p.id === id))
  const [expand, setExpand] = useState(false)
  const [power, setPower] = useState<Tri>('不变')
  const [mode, setMode] = useState<Mode>(MODE_UNCHANGED)
  const [roomSw, setRoomSw] = useState<RoomTri>('不变')
  const [temp, setTemp] = useState(26)
  const [keep, setKeep] = useState(true)
  const operator = recordOperator(mock, user.username)
  /**
   * 本页面这次下发：by 是哪个账号发的（换了账号就不显示它，控制器里留着的是上一个账号的批次）；
   * prev 是发出前现查的「当前账号最近一批」的批次号（null = 当时没有记录；undefined = 当时没查到，不知道）；
   * targets 是这次下发的项目 id
   */
  const [sent, setSent] = useState<{ by: string; prev: string | null | undefined; targets: readonly string[] } | null>(null)
  const sentBy = sent?.by ?? null
  useEffect(clearOldLastResults, [])

  const recordQuery = mock ? (f: Parameters<typeof api.mockUnifiedRecords>[0]) => api.mockUnifiedRecords(f) : undefined
  const { batch, state: run } = useUnifiedBatch({
    getProjects: () => projects,
    mock,
    // 演示下发同写入口一样，先过 beforeSend
    send: mock ? (ps, _q, o) => (o.beforeSend() ? api.mockUnifiedSend(ps, user.username) : Promise.reject(new ApiError('write_blocked', WRITE_RECHECK_TEXT))) : undefined,
    query: recordQuery,
    // 确认后、发送前强制重新拉一次项目列表（每批一次，直接调数据源，不经 S6a 的 hooks 缓存）
    refreshProjects: (signal) => orgSource().projects({ user: session.user, dealerAccount: session.dealerAccount }, {}, signal),
    // 账号绑定：确认时记下，发送前核对
    // 真实模式只认存储里令牌的 sub（就是实际要用的令牌的账号）；解析不出 sub 一律不发（登录状态异常）
    getAccount: () => (mock ? user.username || null : jwtSub(readTokens()?.accessToken) || null),
  })
  /** 点了确认、发出前现查最近一批的这一小段：也按「正在下发」显示 */
  const [starting, setStarting] = useState(false)
  const busy = run.phase !== 'idle'
  const noReplyWait = run.phase === 'waiting' && run.batchId === null
  // 写锁：订阅锁的变化；不在下发中时，已选项目里有被占的（同一块屏上一条下发还没结束）就提示并置灰下发按钮
  useSyncExternalStore(subscribeLock, lockVersion, lockVersion)
  // 进页面：当前账号最近的一批执行记录（刷新页面、换电脑都能看到，不依赖本标签页的存储）
  const latest = useQuery({
    queryKey: ['unified-records', 'latest', mock, operator],
    queryFn: ({ signal }) => fetchLatestBatch(operator, signal, recordQuery),
    enabled: !!operator, staleTime: 0, retry: false,
    // 发送没有应答、等到 35 秒的这段时间：每 2.5 秒刷新一次（这次要是被后端收下了，记录会出现在这里）
    refetchInterval: noReplyWait ? RECORD_EVERY_MS : false,
  })
  // 表里显示哪一批（不能把上一批的记录显示成这一次的）：
  // - 本页面这次下发已被受理（有批次号）：只显示这一批查到的记录，还没查到就空着，不回退到上一批
  // - 这次下发没有应答：只有「最近一批」换成了发出前（确认后现查）没有的新批次、而且它的项目都在这次下发的项目里才显示，否则空着
  //   （同账号在别处发的另一批：项目对不上就不显示；发出前现查过，更早的批次不会被当成新的）
  // - 其他（没发过、没发出、被拒、换了账号）：显示当前账号最近的一批
  const own = sent !== null && sent.by === operator
  const accepted = own && run.batchId !== null
  const noReply = own && run.batchId === null && run.notice === TEXT.noReply
  const appeared = latest.data && sent && sent.prev !== undefined && latest.data.batchId !== sent.prev
    && latest.data.rows.length > 0 && latest.data.rows.every((r) => sent.targets.includes(r.projectId)) ? latest.data.rows : null
  const rows: RecordRow[] | null = accepted ? run.rows ?? [] : noReply ? appeared ?? [] : latest.data?.rows ?? null
  /** 这次下发自己的结果还没有记录可显示（空表的说法不同） */
  const ownEmpty = (accepted || noReply) && rows !== null && rows.length === 0
  // 界面不显示项目 id（S13 走查）：同名项目用序号区分
  // 序号和项目列表用同一份（按整个集成项目算），确认框、结果表里的「X (2)」就是列表里勾的那个
  // 记录里的名称和项目当前的原始名称一致才用序号名；改过名（或不在当前列表里）就照记录显示
  // 照记录显示的那些（比如切换了集成项目）也可能同名：接在当前列表后面按名称加序号，不和列表里已用的显示名撞
  const recName = (r: RecordRow) => r.projectName || projects.find((p) => p.id === r.projectId)?.name || '未知项目'
  const matched = (r: RecordRow) => inGroup.some((p) => p.id === r.projectId && p.name === recName(r))
  const ownNames = seqNames([...inGroup.map((p) => ({ name: p.name, key: 'g:' + p.id })), ...(rows ?? []).filter((r) => !matched(r)).map((r) => ({ name: recName(r), key: 'r:' + r.projectId }))], (x) => x.name, (x) => x.key)
  const rowName = (r: RecordRow) => (matched(r) ? pickNames.get(r.projectId) : ownNames.get('r:' + r.projectId)) ?? recName(r)
  const online = inGroup.filter((p) => p.online)
  const pickedP = picked.map((id) => projects.find((p) => p.id === id)!).filter(Boolean)
  const shownP = expand ? ps : ps.slice(0, 7)
  const locks = busy ? [] : pickedP.map((p) => ({ p, l: lockOf(lockTargetOf(p)) })).filter((x) => x.l)
  // 别的账号占着的锁：只用泛化的一句（otherAccountText），不带锁里的任何信息
  const lockNote = !locks.length ? null
    : locks.some((x) => x.l!.owner === 'other-account') ? otherAccountText(locks.find((x) => x.l!.owner === 'other-account')!.l!)
    : `${LOCK_BUSY_TEXT}（${locks.map((x) => x.p.name).join('、')}），请稍后再下发`

  // 温度设定：按 app_code（同组相同；已选项目优先，没选时看组内项目）。12 和缺失不可用，其他都可用（8 按 1，后端 12/8）（黑名单，capabilities.ts）
  const range = resolveTempRange(null)
  const appBlock = (pickedP.length ? pickedP : inGroup).map((p) => tempAvailability(unifiedAppCode(p.programCode, mock))).find((a) => !a.enabled)
    ?? (inGroup.length ? undefined : tempAvailability(undefined))
  const tempLock: string | null = appBlock && !appBlock.enabled ? appBlock.reason : null
  // 后端 11/25 答复第 16 条：房间关着时温度设定照样生效，不会把房间打开，开启后按此温度运行——这次同时关房间就提示一句
  const roomsNote = !keep && tempLock === null && roomSw === '全部关闭' ? `房间将被关闭，设定的温度${TEXT.tempWhenRoomOn}` : null
  const tempOff = keep || tempLock !== null
  const tempDisabled = tempOff || busy
  const setT = (v: number) => setTemp(clampTemp(v, range))

  const sending = starting || run.phase === 'sending' || run.phase === 'waiting'
  const draft: UnifiedDraft = {
    systemSwitch: power === '开启' ? 1 : power === '关闭' ? 0 : undefined,
    systemMode: mode === MODE_UNCHANGED ? undefined : mode,
    roomSwitch: roomSw === '全部开启' ? 1 : roomSw === '全部关闭' ? 0 : undefined,
    roomTemp: tempOff ? undefined : temp,
  }
  const modeLabel = MODES.find((m) => m.value === mode)!.label

  const send = async () => {
    if (busy || lockNote) return
    if (!picked.length) return toast('请至少选择一个项目', true)
    const s = batch.prepare(picked, draft)
    if (s.phase !== 'confirming') return toast(s.errors[0] ?? TEXT.failure, true)
    const ok = await confirm({
      title: '确认下发统一控制指令',
      body: <>将向以下 <b>{s.targets.length}</b> 个项目下发，并覆盖用户本地设置：
        <div className="kv">{s.items.map((i) => <div key={i.label}><span>{i.label}</span><b>{i.value}</b></div>)}</div>
        <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>{s.targets.map((t) => pickNames.get(t.id) ?? t.name).join('、')}</div>
        {s.items.some((i) => i.label === TEXT.roomTemp) && <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>{TEXT.tempOffNote}。</div>}
        <div className="muted" style={{ marginTop: 4, fontSize: 12.5 }}>执行结果见下方「最近一次执行结果」；失败不会自动重试。</div></>,
      okText: TEXT.confirmOk, danger: true,
    })
    if (!ok) { batch.cancel(); return }
    // 发出前现查一次最近一批：没有应答时靠它分辨「新出现的批次」和「之前就有的」（缓存里的可能是很久以前查的）。查不到记「不知道」
    setStarting(true)
    const pre = operator ? await latest.refetch().catch(() => null) : null
    setSent({ by: operator, prev: pre && pre.isSuccess && !pre.isRefetchError ? pre.data?.batchId ?? null : undefined, targets: s.targets.map((t) => t.id) })
    const started = batch.start()
    setStarting(false)
    const r = await started
    if (r.kind === 'not-sent') return toast(`${TEXT.notSent}：${r.reason}`, true)
    if (r.kind === 'rejected') return toast(`${TEXT.failure}：${r.reason}`, true)
    // 没有应答：不知道后端收没收到，如实提示并刷新记录
    if (r.kind === 'no-reply') { void latest.refetch(); return toast(TEXT.noReply, true) }
    void latest.refetch()
    // 提示只数记录里的状态，不加自己的判断
    const n = (k: RecordResult) => r.rows.filter((x) => x.result === k).length
    if (r.rows.length > 0 && n('success') === r.rows.length) return toast(`${RESULT_LABEL.success}（${r.rows.length} 个项目）`)
    const parts = (['success', 'failure', 'timeout', 'pending'] as const).filter((k) => n(k)).map((k) => `${RESULT_LABEL[k]} ${n(k)} 个`)
    toast(parts.length ? `${parts.join('，')}。未自动重试` : '已下发，执行记录见下方', parts.length > 0)
  }

  const opt = <T,>(cur: T, v: T, set: (v: T) => void, label: ReactNode, key: string) =>
    <button key={key} type="button" className={'opt-btn' + (cur === v ? ' on' : '')} aria-pressed={cur === v} disabled={busy} onClick={() => set(v)}>{label}</button>

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>统一控制</h1><div className="sub">对同一项目组内的多个项目批量设置开关、运行模式、房间开关及温度</div></div>
      </div>
      <div className="ctrl">
        <Card>
          <div className="step-h"><span className="sn">1</span>选择项目</div>
          {isAdmin && (
            <Select value={dealerId} disabled={busy} onValueChange={(v) => { setDealerId(v); setGid(''); setPicked([]) }}>
              <SelectTrigger aria-label="经销商" className="mb-2.5 h-10 w-full text-foreground" />
              <SelectContent>{scope.dealers.map((d) => <SelectItem key={d.id} value={d.id}>经销商：{d.name}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {isAdmin && <DealersError dealers={dealersQ} />}
          <div style={{ position: 'relative', marginBottom: 12 }}>
            <Icon icon={faLayerGroup} style={{ position: 'absolute', left: 14, top: 12, color: 'var(--primary)' }} />
            <Select value={gid} disabled={busy} onValueChange={(v) => { setGid(v); setPicked([]) }}>
              <SelectTrigger aria-label="集成项目" className="h-10 w-full pl-[38px] font-medium text-foreground" />
              <SelectContent>{groups.map((g) => <SelectItem key={g.id} value={g.id}>{groupNames.get(g.id) ?? g.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <InputGroup className="mb-[14px] h-10"><Icon icon={faMagnifyingGlass} /><InputGroupInput className="min-w-0" placeholder="按项目名称检索" value={pq} onChange={(e) => setPq(e.target.value)} /></InputGroup>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, fontSize: 13 }}>
            <label className="row" style={{ cursor: 'pointer' }}><Checkbox disabled={busy} checked={picked.length === online.length && online.length > 0} onCheckedChange={(v) => setPicked(v === true ? online.map((p) => p.id) : [])} />全选在线项目</label>
            <span className="muted">已选 <b className="num" style={{ color: 'var(--text)' }}>{picked.length}</b> / {inGroup.length}</span>
          </div>
          {shownP.map((p) => {
            const on = picked.includes(p.id)
            // 离线项目不能选；已选的项目后来离线了仍可取消勾选（下发时会被拦下并提示）
            const can = !busy && (p.online || on)
            return (
              <div key={p.id} className={'pick' + (on ? ' on' : '') + (!p.online ? ' dis' : '')} onClick={() => can && setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}>
                <Checkbox checked={on} disabled={!can} aria-label={p.name} />
                <div><b>{pickNames.get(p.id) ?? p.name}</b><small>{p.online ? (p.programCode === 12 ? '新风单机版' : '在线') : '离线 · 不可下发'}</small></div>
                <span className="dot" />
              </div>
            )
          })}
          {ps.length === 0 && <div className="faint" style={{ textAlign: 'center', padding: 20, fontSize: 13 }}>没有匹配的项目</div>}
          {ps.length > 7 && <div className="c muted" style={{ fontSize: 12.5, marginTop: 10, cursor: 'pointer', textAlign: 'center' }} onClick={() => setExpand(!expand)}>{expand ? '收起' : `展开其余 ${ps.length - 7} 个项目`} <Icon icon={expand ? faChevronUp : faChevronDown} size="xs" /></div>}
        </Card>

        <Card>
          <div className="step-h"><span className="sn">2</span>设置控制指令<small>选择「不变」的项不会下发</small></div>
          <div className="sec-h"><span><Icon icon={faPowerOff} className="muted" />系统开关</span></div>
          <div className="opt3" role="group" aria-label="系统开关">{(['开启', '关闭', '不变'] as const).map((x) => opt(power, x, setPower, x, x))}</div>
          <div className="sec-h"><span><Icon icon={faWandMagicSparkles} className="muted" />运行模式</span></div>
          <div className="modes" role="group" aria-label="运行模式" style={{ gridTemplateColumns: 'repeat(6, 1fr)' }}>
            {MODES.map((m) => {
              const [ic, c] = MODE_ICON[m.value] ?? [faMinus, '#94a3b8']
              return <button key={m.value} type="button" className={'mode' + (mode === m.value ? ' on' : '')} aria-pressed={mode === m.value} disabled={busy} onClick={() => setMode(m.value)}><Icon icon={ic} style={{ color: c }} />{m.label}</button>
            })}
          </div>
          <div className="sec-h"><span><Icon icon={faDoorOpen} className="muted" />房间开关</span></div>
          <div className="opt3" role="group" aria-label="房间开关">{(['全部开启', '全部关闭', '不变'] as const).map((x) => opt(roomSw, x, setRoomSw, x, x))}</div>
          <div className="sec-h">
            <span><Icon icon={faTemperatureHalf} className="muted" />房间温度设定</span>
            <label className="row muted" style={{ fontWeight: 400, fontSize: 12.5, cursor: tempLock || busy ? 'not-allowed' : 'pointer' }}>
              <Checkbox checked={tempOff} disabled={tempLock !== null || busy} onCheckedChange={(v) => setKeep(v === true)} />保持不变
            </label>
          </div>
          {/* 禁用靠各控件的 disabled 属性（键盘也改不了），透明度只是视觉提示 */}
          <fieldset className="temp-box" data-testid="temp-box" disabled={tempDisabled} aria-disabled={tempDisabled} style={{ margin: 0, minWidth: 0, ...(tempDisabled ? { opacity: 0.5 } : null) }}>
            <legend className="sr-only">房间温度设定</legend>
            <div className="tv">
              <button type="button" className="round" aria-label="降低温度" disabled={tempDisabled || temp <= range.min} onClick={() => setT(temp - range.step)}>−</button>
              <b className="num" aria-live="polite">{temp.toFixed(1)}<small>°C</small></b>
              <button type="button" className="round plus" aria-label="升高温度" disabled={tempDisabled || temp >= range.max} onClick={() => setT(temp + range.step)}>+</button>
            </div>
            {/* 盒子同原生 range：宽 100%、左右 UA 默认外边距 2px、上边距 18px（见 slider.tsx） */}
            <Slider className="mx-[2px] mt-[18px] w-full" aria-label="房间温度设定" disabled={tempDisabled} min={range.min} max={range.max} step={range.step} value={[temp]} onValueChange={([v]) => { if (!tempDisabled) setT(v) }} />
            <div className="ticks num"><span>{range.min}°C</span><span>20°C</span><span>25°C</span><span>{range.max}°C</span></div>
          </fieldset>
          <div className="range-hint">{RANGE_HINT}</div>
          {tempLock && <div className="cap-note" role="note"><Icon icon={faCircleInfo} />{tempLock}{appBlock ? '，房间开关仍可下发。' : ''}</div>}
          {roomsNote && <div className="cap-note" role="note" data-testid="temp-room-note"><Icon icon={faCircleInfo} />{roomsNote}</div>}
        </Card>

        <div className="preview">
          <div className="step-h"><span className="sn">3</span>指令预览</div>
          <div className="pv-kpi"><div><span>目标项目</span><b className="num">{picked.length}<small>个</small></b></div></div>
          <div className="pv-row"><span>系统开关</span><b className={power === '不变' ? 'w' : ''}>{power}</b></div>
          <div className="pv-row"><span>运行模式</span><b className={mode === MODE_UNCHANGED ? 'w' : ''}>{modeLabel}</b></div>
          <div className="pv-row"><span>房间开关</span><b className={roomSw === '不变' ? 'w' : ''}>{roomSw}</b></div>
          <div className="pv-row"><span>温度设定</span><b className={'num ' + (tempOff ? 'w' : '')}>{tempOff ? '不变' : temp.toFixed(1) + '°C'}</b></div>
          <div className="pv-row"><span>执行方式</span><b className="w">立即执行</b></div>
          <div className="pv-warn"><Icon icon={faTriangleExclamation} /> 将覆盖所选项目内用户的本地设置，请谨慎操作。</div>
          {lockNote && <div className="cap-note" role="note"><Icon icon={faCircleInfo} />{lockNote}</div>}
          <button className="btn-send" onClick={send} disabled={busy || lockNote !== null}><Icon icon={sending ? faSpinner : faPaperPlane} spin={sending} />{sending ? '下发中…' : TEXT.confirmOk}</button>
        </div>
      </div>

      {/* 下发进度和如实说明在结果卡片外面；卡片里只有执行记录 */}
      {sending && (
        <div className="muted unified-progress" role="status" style={{ margin: '0 0 12px', fontSize: 13 }}>
          <Icon icon={faSpinner} spin /> {run.phase === 'waiting' ? TEXT.waiting : TEXT.sending}
        </div>
      )}
      {run.notice && sentBy === operator && <div className="cap-note" role="status" data-testid="unified-notice" style={{ margin: '0 0 12px' }}><Icon icon={faCircleInfo} />{run.notice}</div>}
      <Card pad={false} role="region" aria-label="最近一次执行结果">
        <CardHeader pad style={{ marginBottom: 0, paddingBottom: 14 }}>
          <div><CardTitle>最近一次执行结果</CardTitle></div>
        </CardHeader>
        {!rows && latest.isError ? (
          <div className="faint" role="alert" style={{ padding: '18px 22px 22px', fontSize: 13, textAlign: 'center' }}>执行记录加载失败：{latest.error instanceof Error ? latest.error.message : '未知错误'} <Button variant="link" onClick={() => void latest.refetch()}>重试</Button></div>
        ) : !rows && latest.isLoading ? (
          <div className="faint" style={{ padding: '18px 22px 22px', fontSize: 13, textAlign: 'center' }}>加载中…</div>
        ) : !rows || rows.length === 0 ? (
          <div className="faint" style={{ padding: '18px 22px 22px', fontSize: 13, textAlign: 'center' }}>{ownEmpty ? (accepted && run.phase === 'waiting' ? '加载中…' : '暂无这次下发的执行记录') : '暂无执行记录'}</div>
        ) : (
          <Table>
            <TableHeader><TableRow><TableHead>项目</TableHead><TableHead>状态</TableHead><TableHead>操作时间</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((r, i) => (
                <TableRow key={r.id || `${r.projectId}-${i}`}>
                  <TableCell style={{ fontWeight: 500 }}>{rowName(r)}</TableCell>
                  {/* 状态照记录显示；失败、超时下面是记录里的原因（后端给的，不是前端的判断） */}
                  <TableCell>
                    <Badge variant={RESULT_VARIANT[r.result]}>{resultLabel(r)}</Badge>
                    {(r.result === 'failure' || r.result === 'timeout') && r.message && <div className="muted" style={{ marginTop: 4, fontSize: 12.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.message}</div>}
                  </TableCell>
                  <TableCell className="num muted">{r.at ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  )
}
