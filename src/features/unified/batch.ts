// 统一控制的批量下发（12/8 需求，docs/plan-v2.md 4.2、4.3）：一次 unified-ctrls-send 带全部已选项目 → batch_id → 按批次查执行记录。
// 前端不再读设备状态去判断结果：结果表直接显示后端的执行记录（records.ts），只有 等待中 / 成功 / 失败 / 超时 四种。
//
// - prepare(ids, draft)：逐个项目校验（离线、app_code、温度范围、无改动…），任一项目不过就整体不下发、返回错误；全部通过停在
//   confirming，等页面的二次确认。
// - start()：确认后 → 账号检查 → 强制重新拉一次项目列表 → 按最新列表复核每个项目（还在、code 没变、在线、校验结果没变）→ 取写锁
//   → 一次 unified-ctrls-send（不重试）→ 轮询这一批的记录，直到没有「等待中」或满 35 秒。
//   发送前任何一步不过，整批不发（一个请求带全部项目，没有「发一半」）。
// - 写锁只作互斥（同一块屏同时只允许一条在途），不核对：发送前按屏取锁（同一批里前面的项目已占的键不重复取，不自己锁自己；
//   项目其余的键照样查、照样占；任何一个键被别的下发占着 → 整批不发）；beforeSend 链最后认领全部锁；这一批结束（没有「等待中」，
//   或 35 秒）时 finishSent 放锁。没发出 / 明确被拒 → 立刻放。页面卸载后不再轮询，锁到 35 秒自己放。
//   锁落盘到 35 秒为止（只有锁键、账号、截止时间，不带核对数据）：这期间刷新页面、换标签页都还锁着。
// - 发送请求没有应答（超时、断网、5xx、503、200 但没有 batch_id）：不知道后端收没收到。不重发；提示「下发请求没有得到应答，
//   下面是当前账号最近一批的执行记录…」，锁保持到 35 秒，期间页面刷新「当前账号最近一批」。
// - abort()：页面卸载 → 还没发出的不再发（beforeSend 最先看取消信号）；已经发出的请求照常走完，只停轮询。
import { sendUnifiedCtrls, type WriteQuery } from '@/api/ctrl'
import { isApiError } from '@/api/errors'
import { outcomeOf } from '@/api/writeOutcome'
import { acquire, claim, finishSent, isHolder, lockKeysOf, lockOf, markSent, release, settle, type LockToken } from '@/api/writeLock'
import { TEXT } from './constants'
import { LOCK_BUSY_TEXT, lockTargetOf, otherAccountText } from './lock'
import { consoleLogger, makeEntry, type UnifiedLogger } from './log'
import { fetchBatch, hasPending, RECORD_EVERY_MS, RECORD_FIRST_MS, RECORD_WINDOW_MS, type RecordQuery, type RecordRow } from './records'
import { changedFields, describeQuery, formOf, validateUnified, type UnifiedContext, type UnifiedDraft } from './rules'

/** 页面传进来的项目（S6a 的 Project 直接可用） */
export interface BatchProject {
  id: string
  code: string
  name: string
  /** app_code */
  programCode: number
  online: boolean
  /** 写锁键：控制屏号、DTU 号（S6a 的 Project 带着） */
  controlScreenId?: string
  dtuId?: string
}

/** 演示数据的程序编码（11 三恒标准版、21 办公楼宇版、31 别墅五恒版）都是有房间温控的通用版，按 app_code 1 处理 */
const DEMO_GENERAL_CODES = new Set([11, 21, 31])
export function unifiedAppCode(programCode: number, mock: boolean): number {
  return mock && DEMO_GENERAL_CODES.has(programCode) ? 1 : programCode
}

export function contextOf(p: BatchProject | undefined, mock = false): UnifiedContext | null {
  if (!p) return null
  return { projectId: p.id, projectCode: p.code, projectName: p.name, appCode: unifiedAppCode(p.programCode, mock), online: p.online }
}

/**
 * 发送函数：一次请求带全部项目，返回 { batch_id }。beforeSend：写入口在令牌就绪后、真正 fetch 前同步调用，返回 false 就不发
 * （见 http.ts requestWrite）。自己实现的发送函数（演示数据、测试）也必须在「发出」前调用它
 */
export type BatchSender = (projects: readonly BatchProject[], query: WriteQuery<203>, opts: { beforeSend: () => boolean }) => Promise<{ batch_id?: unknown; total?: unknown } | null | undefined>
export const defaultBatchSender: BatchSender = (projects, query, opts) => sendUnifiedCtrls(projects, query, opts)

/** idle 空闲、confirming 等二次确认、sending 正在发送（含发送前的刷新与复核）、waiting 已发出，等这一批的执行结果 */
export type BatchPhase = 'idle' | 'confirming' | 'sending' | 'waiting'
export interface BatchState {
  phase: BatchPhase
  /** prepare 不通过时的错误（已带项目名，去重） */
  errors: string[]
  /** 确认弹窗里列出的将下发的值 */
  items: Array<{ label: string; value: string }>
  /** 本批的目标项目（确认弹窗里列名字） */
  targets: Array<{ id: string; code: string; name: string }>
  /** 最近一次已受理的批次；下一次受理前一直留着 */
  batchId: string | null
  /** 这一批的执行记录；还没查到为 null */
  rows: RecordRow[] | null
  /** 如实说明（发送没有应答、记录查询失败）；没有为 null */
  notice: string | null
}

/**
 * start() 的结果：
 * - sent：后端已受理（拿到批次号），rows 是轮询结束时的记录（可能还有「等待中」：35 秒到了）
 * - not-sent：确定没发出（发送前复核不过、写防护拦截、锁被占、未登录…）
 * - rejected：后端明确拒绝（403、400）
 * - no-reply：请求可能已到后端，但没有得到应答
 */
export type StartResult =
  | { kind: 'sent'; batchId: string; rows: RecordRow[] }
  | { kind: 'not-sent'; reason: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'no-reply' }

export interface BatchDeps {
  getProjects: () => readonly BatchProject[]
  send?: BatchSender
  /** 执行记录查询（默认 getUnifiedCtrlsRecords；演示数据、测试注入） */
  query?: RecordQuery
  log?: UnifiedLogger
  mock?: boolean
  now?: () => number
  /** 等待（默认 setTimeout；信号中止立即结束）；测试注入 */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** 等执行结果的窗口（毫秒，默认 35 秒）：见 RECORD_WINDOW_MS */
  windowMs?: number
  /**
   * 确认后、发送前强制重新拉一次项目列表（每批一次）；发送前复核和 beforeSend 都用这份最新结果。
   * 拉取失败整批不下发。不传则用 getProjects()（只用于测试）
   */
  refreshProjects?: (signal: AbortSignal) => Promise<readonly BatchProject[]>
  /** 当前登录账号（user id，没有就用令牌 sub；演示模式为演示账号名）。确认时记下，发送前核对；轮询途中变了就不再显示这一批 */
  getAccount?: () => string | null
}

export const REFRESH_FAILED_TEXT = '确认后刷新项目在线状态失败，整批未下发'
export const ACCOUNT_CHANGED_TEXT = '登录账号已变化，未下发'
/** 确认时取不到账号（令牌解析不出 sub）：整批不下发 */
export const LOGIN_ABNORMAL_TEXT = '登录状态异常，请重新登录后下发'

const defaultSleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve()
  const t = setTimeout(done, ms)
  function done() { clearTimeout(t); signal.removeEventListener('abort', done); resolve() }
  signal.addEventListener('abort', done)
})

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** 这些项目是不是同一套表单（一份指令发给全部项目，表单不同的不能一起发） */
export const sameForm = (ps: readonly BatchProject[], mock: boolean): boolean => new Set(ps.map((p) => formOf(unifiedAppCode(p.programCode, mock)))).size <= 1
const sameQuery = (a: WriteQuery<203>, b: WriteQuery<203>) => JSON.stringify(a) === JSON.stringify(b)

export function createUnifiedBatch(deps: BatchDeps) {
  const send = deps.send ?? defaultBatchSender
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const mock = deps.mock ?? false
  const windowMs = deps.windowMs ?? RECORD_WINDOW_MS
  const log = (...a: Parameters<typeof makeEntry>) => (deps.log ?? consoleLogger)(makeEntry(...a))

  let state: BatchState = { phase: 'idle', errors: [], items: [], targets: [], batchId: null, rows: null, notice: null }
  /** 已确认待发的这一批 */
  let pending: { ids: string[]; draft: UnifiedDraft; query: WriteQuery<203> } | null = null
  /** 本批的取消信号：abort()（页面卸载）时中止 */
  let ac = new AbortController()
  let running: Promise<StartResult> | null = null
  const subs = new Set<() => void>()

  const emit = (patch: Partial<BatchState>) => {
    state = { ...state, ...patch }
    for (const fn of subs) fn()
  }

  /**
   * 已发出的一批占着的锁：到点（窗口结束）自动放；返回的函数可以提前放。只放一次（finishSent 会发强制重读，看着同一块屏的页面重读一次）。
   * 每批各自一份：上一批的定时器放不掉下一批的锁
   */
  const holdUntil = (tokens: LockToken[], ms: number): (() => void) => {
    let done = false
    const release = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const t of tokens) finishSent(t)
    }
    const timer = setTimeout(release, ms)
    return release
  }

  /** 按给定的项目列表复核一批：都还在、code 没变、在线、校验通过且组装结果没变。返回要发的项目，或不能发的原因 */
  const resolveTargets = (list: readonly BatchProject[], p: NonNullable<typeof pending>): { ok: true; projects: BatchProject[] } | { ok: false; reason: string } => {
    const out: BatchProject[] = []
    for (const id of p.ids) {
      const cur = list.find((x) => x.id === id)
      const before = state.targets.find((t) => t.id === id)
      if (!cur || !before || cur.code !== before.code) return { ok: false, reason: `${before?.name ?? id}：${TEXT.projectChanged}` }
      const v = validateUnified(p.draft, contextOf(cur, mock))
      if (!v.ok) return { ok: false, reason: `${cur.name}：${v.errors[0]}` }
      if (!sameQuery(v.query, p.query)) return { ok: false, reason: `${cur.name}：${TEXT.projectChanged}` }
      out.push(cur)
    }
    // 刷新后应用类型变了、成了两套表单：不发
    if (!sameForm(out, mock)) return { ok: false, reason: TEXT.mixedForms }
    return { ok: true, projects: out }
  }

  /**
   * 轮询这一批的记录（只读）。停下的原因：done 条数够且没有「等待中」；window 窗口结束；aborted 页面卸载；account 换了账号
   * （迟到的响应丢弃，不把这一批显示给别的账号）
   */
  async function watch(batchId: string, expected: number, end: number, account: string | null, signal: AbortSignal): Promise<{ rows: RecordRow[]; stop: 'done' | 'window' | 'aborted' | 'account' }> {
    let rows: RecordRow[] = []
    let failed = false
    await sleep(RECORD_FIRST_MS, signal)
    for (;;) {
      if (signal.aborted) return { rows, stop: 'aborted' }
      try {
        const got = await fetchBatch(batchId, signal, deps.query)
        if (signal.aborted) return { rows, stop: 'aborted' }
        if (deps.getAccount && deps.getAccount() !== account) { emit({ rows: null, batchId: null, notice: null }); return { rows: [], stop: 'account' } }
        rows = got
        failed = false
        emit({ rows, notice: null })
        if (rows.length >= expected && !hasPending(rows)) return { rows, stop: 'done' }
      } catch {
        if (signal.aborted) return { rows, stop: 'aborted' }
        failed = true
      }
      if (now() + RECORD_EVERY_MS > end) {
        if (failed) emit({ notice: TEXT.recordsFailed })
        return { rows, stop: 'window' }
      }
      await sleep(RECORD_EVERY_MS, signal)
    }
  }

  async function run(p: NonNullable<typeof pending>): Promise<StartResult> {
    const codes = state.targets.map((t) => t.code)
    const fields = changedFields(p.query)
    const notSent = (reason: string, code: string, error?: unknown): StartResult => {
      log('failure', { projectCodes: codes, codes: ['NOT_SENT', code], error, fields })
      return { kind: 'not-sent', reason }
    }
    const signal = ac.signal
    const account = deps.getAccount ? deps.getAccount() : null
    if (deps.getAccount && account === null) return notSent(LOGIN_ABNORMAL_TEXT, 'ACCOUNT')

    // 确认后、发送前强制刷新一次项目列表（每批一次）
    let list: readonly BatchProject[]
    try { list = deps.refreshProjects ? await deps.refreshProjects(signal) : deps.getProjects() } catch (e) {
      return notSent(signal.aborted ? TEXT.aborted : REFRESH_FAILED_TEXT, signal.aborted ? 'ABORTED' : 'REFRESH_FAILED', e)
    }
    if (signal.aborted) return notSent(TEXT.aborted, 'ABORTED')
    const checked = resolveTargets(list, p)
    if (!checked.ok) return notSent(checked.reason, 'PROJECT_CHANGED')
    const projects = checked.projects

    // 写锁：按屏取。同一批里前面的项目已占的键不重复取（两个项目共用一块屏，不自己锁自己），
    // 但这个项目其余的键（DTU、项目）照样要查、要占；任何一个键被别的下发占着 → 整批不发，已取的放回
    const tokens: LockToken[] = []
    const mine = new Set<string>()
    for (const pr of projects) {
      const target = lockTargetOf(pr)
      const keys = lockKeysOf(target)
      if (keys.every((k) => mine.has(k))) continue
      const got = acquire(target, pr.name, tokens)
      if (!got.ok) {
        for (const t of tokens) release(t)
        return notSent(got.busy.owner === 'other-account' ? otherAccountText(got.busy) : `${LOCK_BUSY_TEXT}（${pr.name}）`, 'LOCK_BUSY')
      }
      tokens.push(got.token)
      for (const k of keys) mine.add(k)
    }

    // beforeSend 链：取消信号最先；账号没变；全部锁仍由本批持有；最后才认领（认领成功即视为已发出）
    let claimed = false
    const beforeSend = () => {
      if (signal.aborted) return false
      if (deps.getAccount && deps.getAccount() !== account) return false
      if (!tokens.every(isHolder)) return false
      for (const t of tokens) claim(t)
      claimed = true
      return true
    }
    log('send', { projectCodes: codes, fields })
    emit({ phase: 'sending' })
    const startedAt = now()
    let out: ReturnType<BatchSender>
    try { out = send(projects, p.query, { beforeSend }) } catch (e) { out = Promise.reject(e) }
    // 登记原写（不带核对数据、不核对；只作互斥的锁落盘到窗口结束：这期间刷新页面、换标签页都还锁着）
    for (const t of tokens) markSent(t, out, undefined, { holdMs: windowMs })
    const failAll = () => { for (const t of tokens) settle(t, 'fail') }

    let reply: Awaited<ReturnType<BatchSender>> = null
    let error: unknown = null
    try { reply = await out } catch (e) { error = e ?? new Error(TEXT.failure) }

    if (error !== null) {
      // 没认领 = 写入口在发出前就拦下了（写防护、令牌、beforeSend 不过）：确定没发
      const o = !claimed ? 'not-sent' : isApiError(error) && error.kind === 'unavailable' ? 'unknown' : outcomeOf(error)
      if (o === 'not-sent') {
        failAll()
        const reason = signal.aborted ? TEXT.aborted : deps.getAccount && deps.getAccount() !== account ? ACCOUNT_CHANGED_TEXT : errText(error)
        return notSent(reason, signal.aborted ? 'ABORTED' : 'NOT_SENT', error)
      }
      if (o === 'rejected') {
        failAll()
        log('failure', { projectCodes: codes, codes: ['REJECTED'], error, fields })
        return { kind: 'rejected', reason: errText(error) }
      }
    }
    const batchId = error === null && typeof reply?.batch_id === 'string' && reply.batch_id ? reply.batch_id : null
    const end = startedAt + windowMs
    // 已发出（或可能已发出）：锁保持到这一批结束；不管页面还在不在，最迟到窗口结束放开
    const releaseHeld = holdUntil(tokens, Math.max(0, end - now()))
    if (!batchId) {
      // 没有应答、或应答里没有批次号：不知道后端收没收到。不重发；锁保持到窗口结束
      log('no-reply', { projectCodes: codes, codes: [error === null ? 'NO_BATCH' : 'NO_REPLY'], error, fields })
      // 表里不再留上一批（页面改显示「当前账号最近一批」，这次要是被后端收下了会出现在那里）
      emit({ phase: 'waiting', notice: TEXT.noReply, batchId: null, rows: null })
      await sleep(Math.max(0, end - now()), signal)
      if (!signal.aborted) releaseHeld()
      return { kind: 'no-reply' }
    }
    log('sent', { projectCodes: codes, fields })
    emit({ phase: 'waiting', batchId, rows: null, notice: null })
    // 这一批应有的记录数：后端给了 total 就用它，否则按每个项目一条
    const total = Number(reply?.total)
    const { rows, stop } = await watch(batchId, Number.isFinite(total) && total > 0 ? total : projects.length, end, account, signal)
    // 记录都有了结果、或窗口结束：放锁。页面已卸载、换了账号：不提前放（这一批可能还在执行），交给上面的定时器
    if (stop === 'done' || stop === 'window') releaseHeld()
    log('records', { projectCodes: codes, codes: [stop === 'done' ? 'DONE' : stop === 'window' ? 'PENDING' : stop === 'account' ? 'ACCOUNT' : 'ABORTED'] })
    return { kind: 'sent', batchId, rows }
  }

  return {
    getState: () => state,
    subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } },

    prepare(ids: readonly string[], draft: UnifiedDraft): BatchState {
      if (state.phase !== 'idle') return state
      pending = null
      const uniq = [...new Set(ids)]
      if (!uniq.length) { emit({ errors: [TEXT.noProject], items: [], targets: [] }); return state }
      const list = deps.getProjects()
      // 已选项目必须是同一套表单（只改系统开关时各套表单组装出来的指令一样，下面的逐项校验拦不住，所以单独查）
      if (!sameForm(uniq.map((id) => list.find((x) => x.id === id)).filter((x): x is BatchProject => !!x), mock)) { emit({ errors: [TEXT.mixedForms], items: [], targets: [] }); log('blocked', { codes: ['MIXED_FORMS'] }); return state }
      const errs: Array<{ name: string; msg: string }> = []
      const targets: BatchState['targets'] = []
      let query: WriteQuery<203> | null = null
      for (const id of uniq) {
        const p = list.find((x) => x.id === id)
        if (!p) { errs.push({ name: id, msg: TEXT.noProject }); continue }
        // 同一块屏上一条下发还没结束：整体不下发
        const busy = lockOf(lockTargetOf(p))
        if (busy) { errs.push({ name: p.name, msg: busy.owner === 'other-account' ? otherAccountText(busy) : LOCK_BUSY_TEXT }); continue }
        const v = validateUnified(draft, contextOf(p, mock))
        if (!v.ok) { for (const m of v.errors) errs.push({ name: p.name, msg: m }); log('blocked', { projectCodes: [p.code], codes: v.issues.map((i) => i.code) }); continue }
        // 一份指令发给全部项目：各项目组装出来的必须是同一份
        if (query && !sameQuery(query, v.query)) { errs.push({ name: p.name, msg: TEXT.projectChanged }); continue }
        query = v.query
        targets.push({ id: p.id, code: p.code, name: p.name })
      }
      if (errs.length || !query) {
        // 全部项目同一条错误（如「没有要下发的设置」）只显示一次
        const msgs = new Set(errs.map((e) => e.msg))
        const errors = msgs.size === 1 && errs.length === uniq.length ? [...msgs] : [...new Set(errs.map((e) => `${e.name}：${e.msg}`))]
        emit({ errors, items: [], targets: [] })
        return state
      }
      pending = { ids: uniq, draft: { ...draft }, query }
      ac = new AbortController()
      emit({ phase: 'confirming', errors: [], items: describeQuery(query), targets })
      return state
    },

    cancel() {
      if (state.phase !== 'confirming') return
      log('cancel', { projectCodes: state.targets.map((t) => t.code) })
      pending = null
      emit({ phase: 'idle', errors: [], items: [], targets: [] })
    },

    /** 发送一次并等这一批的执行结果；重复调用返回同一个 Promise。不重试 */
    start(): Promise<StartResult> {
      if (running) return running
      const p = pending
      if (state.phase !== 'confirming' || !p) return Promise.resolve<StartResult>({ kind: 'not-sent', reason: TEXT.noProject })
      pending = null
      log('confirm', { projectCodes: state.targets.map((t) => t.code), fields: changedFields(p.query) })
      // 上一批的批次号和记录不带进这一次（这次没发出、被拒时页面显示「最近一批」，不是控制器里留着的上一批）
      emit({ phase: 'sending', notice: null, batchId: null, rows: null })
      running = run(p)
        // run 内部不该抛；万一抛了按没有应答处理（不能让用户以为没发而重复下发）
        .catch((): StartResult => ({ kind: 'no-reply' }))
        .finally(() => {
          running = null
          emit({ phase: 'idle', items: [], targets: [] })
        })
      return running
    },

    /** 页面卸载：还没发出的不再发；已发出的只停轮询（锁到 35 秒由定时器放） */
    abort() {
      ac.abort()
      pending = null
      if (state.phase === 'confirming') emit({ phase: 'idle', errors: [], items: [], targets: [] })
    },
  }
}

export type UnifiedBatch = ReturnType<typeof createUnifiedBatch>
