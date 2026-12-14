// @vitest-environment jsdom
// 统一控制的批量下发（12/8 需求）：一次请求带全部项目、按批次显示执行记录、写锁只作互斥。
// 只注入发送函数、记录查询和时钟，不发任何请求；写锁用真的（src/api/writeLock.ts）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { __resetWriteLockForTests, acquire, currentAccount, lockOf, MUTEX_PREFIX, onForceReread, OTHER_ACCOUNT_TEXT, STORAGE_PREFIX } from '@/api/writeLock'

type Account = ReturnType<typeof currentAccount>
import { ACCOUNT_CHANGED_TEXT, createUnifiedBatch, LOGIN_ABNORMAL_TEXT, REFRESH_FAILED_TEXT, type BatchDeps, type BatchProject, type BatchSender } from '../batch'
import { TEXT } from '../constants'
import { LOCK_BUSY_TEXT, lockTargetOf } from '../lock'
import type { UnifiedLogEntry } from '../log'
import { RECORD_EVERY_MS, RECORD_FIRST_MS, RECORD_WINDOW_MS, RESULT_LABEL, type RecordFilter } from '../records'

/** 两个测试项目共用一块控制屏（真实情况）；P3 是另一块屏 */
const P1: BatchProject = { id: 'p1', code: '240829001', name: '测试项目0829', programCode: 1, online: true, controlScreenId: 'S1' }
const P2: BatchProject = { id: 'p2', code: '260911001', name: '测试项目0911', programCode: 1, online: true, controlScreenId: 'S1' }
const P3: BatchProject = { id: 'p3', code: '221031001', name: '办公室', programCode: 1, online: true, controlScreenId: 'S3' }
const POFF: BatchProject = { id: 'poff', code: '221031002', name: '离线项目', programCode: 1, online: false, controlScreenId: 'S4' }
const P12: BatchProject = { id: 'p12', code: '260911002', name: '新风单机', programCode: 12, online: true, controlScreenId: 'S5' }

const rec = (projectId: string, result: unknown, extra: Record<string, unknown> = {}) => ({
  id: `r-${projectId}`, batch_id: 'B1', project_id: projectId, project_name: projectId, project_code: '1', result, operate_time: '2026-12-08 01:09:00', operator_id: 'u1', ...extra,
})

let acct: Account
let account: string | null

interface Opts extends Partial<BatchDeps> {
  /** 每次查询返回什么（最后一个一直用下去）；Error 就抛 */
  replies?: Array<unknown | (() => unknown)>
  projects?: BatchProject[]
}
function setup(o: Opts = {}) {
  let t = 0
  let n = 0
  let list = o.projects ?? [P1, P2, P3, POFF, P12]
  const sleeps: number[] = []
  const logs: UnifiedLogEntry[] = []
  const replies = o.replies ?? [{ records: [rec('p1', 2), rec('p2', 2), rec('p3', 2)] }]
  const query = vi.fn(async (_f: RecordFilter) => {
    const r = replies[Math.min(n++, replies.length - 1)]
    const v = typeof r === 'function' ? (r as () => unknown)() : r
    if (v instanceof Error) throw v
    return v
  })
  const send = vi.fn<BatchSender>(async (ps, _q, opts) => {
    if (!opts.beforeSend()) throw new ApiError('write_blocked', '发送前复核未通过')
    return { batch_id: 'B1', total: ps.length }
  })
  const deps: BatchDeps = {
    getProjects: () => list,
    send,
    query,
    log: (e) => logs.push(e),
    now: () => t,
    sleep: async (ms) => { sleeps.push(ms); t += ms },
    getAccount: () => account,
    ...o,
  }
  const batch = createUnifiedBatch(deps)
  return { batch, send: (deps.send ?? send) as typeof send, query, sleeps, logs, elapsed: () => t, setProjects: (ps: BatchProject[]) => { list = ps } }
}
const locked = (p: BatchProject) => lockOf(lockTargetOf(p)) !== null

beforeEach(() => {
  acct = { user: 'u1', gen: 1 }
  account = 'u1'
  localStorage.clear()
  __resetWriteLockForTests(() => acct)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('prepare：逐个项目校验，任一不过整体不下发', () => {
  it('通过：停在 confirming，列出将下发的值和目标项目', () => {
    const { batch } = setup()
    const s = batch.prepare(['p1', 'p2', 'p1'], { roomSwitch: 1, roomTemp: 24 })
    expect(s).toMatchObject({ phase: 'confirming', errors: [] })
    expect(s.items).toEqual([{ label: TEXT.roomSwitch, value: TEXT.on }, { label: TEXT.roomTemp, value: '24°C' }])
    expect(s.targets.map((x) => x.id)).toEqual(['p1', 'p2'])
  })
  it.each([
    ['没选项目', [], { roomSwitch: 1 }, [TEXT.noProject]],
    ['没有改动（全部项目同一条错误只显示一次）', ['p1', 'p2'], {}, [TEXT.noChanges]],
    ['有离线项目', ['p1', 'poff'], { roomSwitch: 1 }, [`离线项目：${TEXT.offline}`]],
    ['app_code 12 没有房间温度', ['p12'], { roomTemp: 24 }, [TEXT.roomNotForApp]],
    ['app_code 12 没有房间开关', ['p12'], { roomSwitch: 1 }, [TEXT.roomNotForApp]],
    ['通用版没有新风设置', ['p1'], { freshSwitch: 1 }, [TEXT.freshNotForApp]],
    ['两套表单的项目混选（只改系统开关也不行）', ['p1', 'p12'], { systemSwitch: 1 }, [TEXT.mixedForms]],
    ['项目不在列表里', ['nope'], { roomSwitch: 1 }, [TEXT.noProject]],
  ] as const)('%s → 不进确认', (_n, ids, draft, errors) => {
    const { batch, send } = setup()
    expect(batch.prepare(ids, draft)).toMatchObject({ phase: 'idle', errors })
    expect(send).not.toHaveBeenCalled()
  })
  it('同一块屏上一条下发还没结束 → 整体不下发', () => {
    const { batch } = setup()
    acquire(lockTargetOf(P2), '别的下发')
    // P1 和 P2 共用一块屏：锁在 P2 名下，选 P1 也被拦
    expect(batch.prepare(['p1', 'p3'], { roomSwitch: 1 })).toMatchObject({ phase: 'idle', errors: [`测试项目0829：${LOCK_BUSY_TEXT}`] })
  })
  it('别的账号占着的锁：只给固定文案，不带锁里的信息', () => {
    const { batch } = setup()
    acquire(lockTargetOf(P1), '机密标签')
    acct = { user: 'u2', gen: 5 }
    const s = batch.prepare(['p1'], { roomSwitch: 1 })
    expect(s.errors).toEqual([OTHER_ACCOUNT_TEXT])
    expect(JSON.stringify(s)).not.toContain('机密标签')
  })
  it('cancel：回到空闲，之后 start 不发', async () => {
    const { batch, send } = setup()
    batch.prepare(['p1'], { roomSwitch: 1 })
    batch.cancel()
    expect(batch.getState().phase).toBe('idle')
    expect(await batch.start()).toMatchObject({ kind: 'not-sent' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('start：一次请求带全部已选项目', () => {
  it('只发一次，带全部项目和同一份指令；结果是这一批的执行记录', async () => {
    const { batch, send, query } = setup()
    batch.prepare(['p1', 'p2', 'p3'], { systemSwitch: 1, roomTemp: 24 })
    const r = await batch.start()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
    expect(send.mock.calls[0][1]).toMatchObject({ systemSwitch: 1, systemMode: 0, roomSwitch: -1, roomTemp: 24 })
    expect(r).toMatchObject({ kind: 'sent', batchId: 'B1' })
    if (r.kind === 'sent') expect(r.rows.map((x) => [x.projectId, RESULT_LABEL[x.result as 'success']])).toEqual([['p1', '成功'], ['p2', '成功'], ['p3', '成功']])
    expect(query.mock.calls[0][0]).toMatchObject({ batch_id: 'B1' })
    expect(batch.getState()).toMatchObject({ phase: 'idle', batchId: 'B1', notice: null })
    expect(batch.getState().rows).toHaveLength(3)
  })
  it('重复调用 start 返回同一个 Promise，不会发第二次', async () => {
    const { batch, send } = setup()
    batch.prepare(['p3'], { roomSwitch: 0 })
    const a = batch.start()
    const b = batch.start()
    expect(a).toBe(b)
    await a
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('发送中、等结果时不能再 prepare', async () => {
    let seen = ''
    const { batch } = setup({ replies: [() => { seen = batch.prepare(['p3'], { roomSwitch: 1 }).phase; return { records: [rec('p3', 2)] } }] })
    batch.prepare(['p3'], { roomSwitch: 0 })
    await batch.start()
    expect(seen).toBe('waiting')
  })
})

describe('执行记录轮询：到没有「等待中」或满 35 秒', () => {
  it('1 秒后查第一次，之后每 2.5 秒；等待中 → 成功 / 失败就停', async () => {
    const { batch, query, sleeps } = setup({ replies: [
      { records: [rec('p1', 1), rec('p3', 1)] },
      { records: [rec('p1', 2), rec('p3', 1)] },
      { records: [rec('p1', 2), rec('p3', 3, { message: '控制屏未连接' })] },
    ] })
    const seen: string[] = []
    batch.subscribe(() => { const s = batch.getState(); if (s.rows) seen.push(s.rows.map((r) => r.result).join(',')) })
    batch.prepare(['p1', 'p3'], { roomSwitch: 1 })
    const r = await batch.start()
    expect(query).toHaveBeenCalledTimes(3)
    expect(sleeps).toEqual([RECORD_FIRST_MS, RECORD_EVERY_MS, RECORD_EVERY_MS])
    expect([...new Set(seen)]).toEqual(['pending,pending', 'success,pending', 'success,failure'])
    if (r.kind !== 'sent') throw new Error('应为 sent')
    expect(r.rows[1]).toMatchObject({ result: 'failure', message: '控制屏未连接' })
  })
  it('一直等待中：35 秒到了就停，记录照原样（还是等待中）', async () => {
    const { batch, elapsed } = setup({ replies: [{ records: [rec('p3', 1)] }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    const r = await batch.start()
    expect(elapsed()).toBeLessThanOrEqual(RECORD_WINDOW_MS)
    expect(elapsed()).toBeGreaterThan(RECORD_WINDOW_MS - RECORD_EVERY_MS)
    expect(r).toMatchObject({ kind: 'sent', rows: [{ result: 'pending' }] })
    expect(batch.getState().phase).toBe('idle')
  })
  it('记录还没写全（条数少于项目数）：接着查，不提前停', async () => {
    const { batch, query } = setup({ replies: [{ records: [rec('p1', 2)] }, { records: [rec('p1', 2), rec('p3', 2)] }] })
    batch.prepare(['p1', 'p3'], { roomSwitch: 1 })
    await batch.start()
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('超时（4）是终态：照记录显示，不再等', async () => {
    const { batch, query } = setup({ replies: [{ records: [rec('p3', 4, { message: '控制屏 30 秒内未回调' })] }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await batch.start()).toMatchObject({ kind: 'sent', rows: [{ result: 'timeout', message: '控制屏 30 秒内未回调' }] })
    expect(query).toHaveBeenCalledTimes(1)
  })
  it('记录查询一直失败：到 35 秒停，如实提示「执行记录查询失败」', async () => {
    const { batch } = setup({ replies: [new ApiError('server', 'x', { status: 500 })] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await batch.start()).toMatchObject({ kind: 'sent', rows: [] })
    expect(batch.getState()).toMatchObject({ notice: TEXT.recordsFailed, rows: null, batchId: 'B1' })
  })
  it('查询失败一次后恢复：提示不留', async () => {
    const { batch } = setup({ replies: [new Error('x'), { records: [rec('p3', 2)] }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    await batch.start()
    expect(batch.getState()).toMatchObject({ notice: null, rows: [{ result: 'success' }] })
  })
  it('轮询途中换了账号：这一批不再显示（不把记录给别的账号看）', async () => {
    const { batch } = setup({ replies: [{ records: [rec('p3', 1)] }, () => { account = 'u2'; return { records: [rec('p3', 2)] } }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await batch.start()).toMatchObject({ kind: 'sent', rows: [] })
    expect(batch.getState()).toMatchObject({ rows: null, batchId: null })
  })
})

describe('写锁只作互斥', () => {
  it('同一批里同一块屏出现两次：不自己锁自己，照常发出；等结果期间锁着，结束后放开并发强制重读', async () => {
    const reread = vi.fn()
    let during: boolean[] = []
    const { batch, send } = setup({ replies: [() => { during = [locked(P1), locked(P2), locked(P3)]; return { records: [rec('p1', 2), rec('p2', 2), rec('p3', 2)] } }] })
    onForceReread(reread)
    batch.prepare(['p1', 'p2', 'p3'], { roomSwitch: 1 })
    expect((await batch.start()).kind).toBe('sent')
    expect(send).toHaveBeenCalledTimes(1)
    expect(during).toEqual([true, true, true])
    expect([locked(P1), locked(P2), locked(P3)]).toEqual([false, false, false])
    // 三个项目各放一次（P2 和 P1 共用屏，它那把锁只占自己的项目键）
    expect(reread.mock.calls.map((c) => c[0].projectId).sort()).toEqual(['p1', 'p2', 'p3'])
  })
  it('同批两个项目共用屏、但第二个项目另有自己的 DTU，且它被别的下发占着：整批不发（第 1 轮评审）', async () => {
    const A: BatchProject = { ...P1, dtuId: 'D1' }
    const B: BatchProject = { ...P2, dtuId: 'D2' }
    const { batch, send } = setup({ projects: [A, B], refreshProjects: async () => { acquire({ id: 'other', dtuId: 'D2' }, '别的下发'); return [A, B] } })
    batch.prepare(['p1', 'p2'], { roomSwitch: 1 })
    expect(await batch.start()).toEqual({ kind: 'not-sent', reason: `${LOCK_BUSY_TEXT}（测试项目0911）` })
    expect(send).not.toHaveBeenCalled()
    // 已取的（A 的屏）放回
    expect(lockOf('screen:S1')).toBeNull()
    expect(lockOf('dtu:D2')).toMatchObject({ projectId: 'other' })
  })
  it('同批两个项目共用屏、第二个项目自己的 DTU 没被占：照常发，等结果期间它的 DTU 和项目键也锁着', async () => {
    const A: BatchProject = { ...P1, dtuId: 'D1' }
    const B: BatchProject = { ...P2, dtuId: 'D2' }
    let during: unknown[] = []
    const { batch, send } = setup({ projects: [A, B], replies: [() => { during = ['screen:S1', 'dtu:D1', 'project:p1', 'dtu:D2', 'project:p2'].map((k) => lockOf(k) !== null); return { records: [rec('p1', 2), rec('p2', 2)] } }] })
    batch.prepare(['p1', 'p2'], { roomSwitch: 1 })
    expect((await batch.start()).kind).toBe('sent')
    expect(send).toHaveBeenCalledTimes(1)
    expect(during).toEqual([true, true, true, true, true])
    expect(lockOf('dtu:D2')).toBeNull()
  })
  it('等结果期间锁落盘（互斥锁的前缀，不带核对数据），刷新页面也还锁着；这一批结束后记录删掉（第 1 轮评审）', async () => {
    let keys: string[] = []
    let raw: Record<string, unknown> = {}
    const { batch } = setup({ replies: [() => { keys = Object.keys(localStorage); raw = JSON.parse(localStorage.getItem(MUTEX_PREFIX + 'screen:S3')!); return { records: [rec('p3', 2)] } }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    await batch.start()
    expect(keys).toEqual([MUTEX_PREFIX + 'screen:S3'])
    expect(keys.some((k) => k.startsWith(STORAGE_PREFIX))).toBe(false)
    expect(raw).toMatchObject({ keys: ['screen:S3', 'project:p3'], projectId: 'p3', userId: 'u1' })
    expect((raw.until as number) - (raw.sentAt as number)).toBe(RECORD_WINDOW_MS)
    expect(Object.keys(raw)).not.toContain('target')
    expect(Object.keys(localStorage)).toEqual([])
  })
  it('发送没有应答时锁同样落盘，页面卸载后记录还在（刷新也不能再发）', async () => {
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { o.beforeSend(); throw new ApiError('timeout', '请求超时') })
    let h: ReturnType<typeof setup>
    let keys: string[] = []
    // 等待窗口期间页面卸载
    h = setup({ send, sleep: async () => { keys = Object.keys(localStorage); h.batch.abort() } })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    await h.batch.start()
    expect(keys).toEqual([MUTEX_PREFIX + 'screen:S3'])
    expect(Object.keys(localStorage)).toEqual([MUTEX_PREFIX + 'screen:S3'])
    expect(locked(P3)).toBe(true)
  })
  it('确认之后、发送之前屏被别的下发占了：整批不发，已取的锁放回', async () => {
    const { batch, send } = setup({ refreshProjects: async () => { acquire(lockTargetOf(P1), '别的下发'); return [P1, P2, P3] } })
    batch.prepare(['p3', 'p1'], { roomSwitch: 1 })
    expect(await batch.start()).toEqual({ kind: 'not-sent', reason: `${LOCK_BUSY_TEXT}（测试项目0829）` })
    expect(send).not.toHaveBeenCalled()
    expect(locked(P3)).toBe(false)
    expect(locked(P1)).toBe(true)
  })
  it('一直等待中：35 秒到了放锁', async () => {
    const { batch } = setup({ replies: [{ records: [rec('p3', 1)] }] })
    batch.prepare(['p3'], { roomSwitch: 1 })
    await batch.start()
    expect(locked(P3)).toBe(false)
  })
})

describe('发送本身的结果', () => {
  it.each([
    ['超时', new ApiError('timeout', '请求超时')],
    ['断网', new ApiError('network', '网络错误')],
    ['500', new ApiError('server', 'x', { status: 500 })],
    ['503（批量接口的 503 含义不明，不当成没发）', new ApiError('unavailable', 'x', { status: 503, code: 14 })],
    ['非 ApiError', new Error('boom')],
  ])('%s → 没有应答：不重发，如实提示，锁保持到 35 秒', async (_n, err) => {
    let lockedWhileWaiting = false
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { o.beforeSend(); throw err })
    const h = setup({ send, sleep: async () => { lockedWhileWaiting = locked(P3) } })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    const seen: Array<string | null> = []
    h.batch.subscribe(() => seen.push(h.batch.getState().notice))
    expect(await h.batch.start()).toEqual({ kind: 'no-reply' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(seen).toContain(TEXT.noReply)
    expect(h.batch.getState().notice).toBe(TEXT.noReply)
    expect(lockedWhileWaiting).toBe(true)
    expect(h.query).not.toHaveBeenCalled()
    expect(locked(P3)).toBe(false)
  })
  it('200 但没有批次号 → 同样按没有应答', async () => {
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { o.beforeSend(); return {} })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'no-reply' })
  })
  it.each([
    ['403', new ApiError('forbidden', '没有权限', { status: 403 })],
    ['400', new ApiError('bad_request', '参数错误', { status: 400 })],
  ])('%s → 后端明确拒绝：立刻放锁，不查记录', async (_n, err) => {
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { o.beforeSend(); throw err })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'rejected', reason: err.message })
    await Promise.resolve()
    expect(locked(P3)).toBe(false)
    expect(h.query).not.toHaveBeenCalled()
    expect(h.batch.getState()).toMatchObject({ phase: 'idle', notice: null })
  })
  it.each([
    ['写防护拦截（发出前）', new ApiError('write_blocked', '项目不在下发名单内：221031001')],
    ['未登录（401）', new ApiError('unauthenticated', '登录状态已更新，请重新下发', { status: 401 })],
  ])('%s → 未下发：放锁', async (_n, err) => {
    const send = vi.fn<BatchSender>(async () => { throw err })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: err.message })
    expect(locked(P3)).toBe(false)
    expect(h.query).not.toHaveBeenCalled()
  })
  it('发送函数同步抛错也按未下发处理', async () => {
    const send = vi.fn<BatchSender>(() => { throw new ApiError('write_blocked', '写消息不合规') })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: '写消息不合规' })
    expect(locked(P3)).toBe(false)
  })
})

describe('发送前复核：不过就整批不发', () => {
  it('确认后刷新项目列表失败', async () => {
    const h = setup({ refreshProjects: async () => { throw new Error('x') } })
    h.batch.prepare(['p1', 'p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: REFRESH_FAILED_TEXT })
    expect(h.send).not.toHaveBeenCalled()
  })
  it.each([
    ['有项目离线了', [P1, { ...P3, online: false }], `办公室：${TEXT.offline}`],
    ['有项目不见了', [P1], `办公室：${TEXT.projectChanged}`],
    ['项目编号变了', [P1, { ...P3, code: '999' }], `办公室：${TEXT.projectChanged}`],
    ['app_code 变成 12（没有房间开关和温度）', [P1, { ...P3, programCode: 12 }], `办公室：${TEXT.roomNotForApp}`],
  ])('%s', async (_n, fresh, reason) => {
    const h = setup({ refreshProjects: async () => fresh })
    h.batch.prepare(['p1', 'p3'], { roomSwitch: 1, roomTemp: 24 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason })
    expect(h.send).not.toHaveBeenCalled()
    expect([locked(P1), locked(P3)]).toEqual([false, false])
  })
  it('刷新后已选项目成了两套表单（只改系统开关，逐项校验都过）→ 不发', async () => {
    const h = setup({ refreshProjects: async () => [P1, { ...P3, programCode: 12 }] })
    h.batch.prepare(['p1', 'p3'], { systemSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: TEXT.mixedForms })
    expect(h.send).not.toHaveBeenCalled()
    expect([locked(P1), locked(P3)]).toEqual([false, false])
  })
  it('app_code 12 的表单：新风 5 项进确认框和发出的指令；日志只记字段名', async () => {
    const h = setup({ replies: [{ records: [rec('p12', 2)] }] })
    // 露点控制只在除湿下能选（12/14）；风速选「低」（0，真实指令）
    const st = h.batch.prepare(['p12'], { systemMode: 5, freshSwitch: 0, controlType: 1, dewPoint: 15.5, windSpeed: 0 })
    expect(st).toMatchObject({ phase: 'confirming', errors: [] })
    expect(st.items).toEqual([{ label: '运行模式', value: '除湿' }, { label: '新风机开关', value: '关闭' }, { label: '控制类型', value: '露点控制' }, { label: '露点设定', value: '15.5 °C' }, { label: '风速', value: '低' }])
    await h.batch.start()
    expect(h.send.mock.calls[0][1]).toEqual({ systemSwitch: -1, systemMode: 5, roomSwitch: -1, roomTemp: -1, freshDehumidifierSwitch: 0, controlType: 1, dewPoint: 15.5, humiditySet: -1, windSpeed: 0 })
    expect(h.logs.find((e) => e.event === 'send')?.fields).toEqual(['systemMode', 'freshDehumidifierSwitch', 'controlType', 'dewPoint', 'windSpeed'])
    expect(JSON.stringify(h.logs)).not.toMatch(/15\.5/)
  })
  it('app_code 12：供热 + 露点控制（12/14 不允许）→ 停在校验，不进确认、不发', async () => {
    const h = setup()
    const st = h.batch.prepare(['p12'], { systemMode: 9, controlType: 1, dewPoint: 15.5 })
    expect(st).toMatchObject({ phase: 'idle', errors: [TEXT.controlTypeNotForMode('供热')] })
    expect(h.send).not.toHaveBeenCalled()
  })
  it('混选被拦时记一条 blocked（MIXED_FORMS）', () => {
    const h = setup()
    h.batch.prepare(['p1', 'p12'], { systemSwitch: 1 })
    expect(h.logs).toEqual([expect.objectContaining({ event: 'blocked', codes: ['MIXED_FORMS'] })])
  })
  it('发给写入口的是刷新后的项目对象', async () => {
    const fresh = [{ ...P3, name: '办公室（新）' }]
    const h = setup({ refreshProjects: async () => fresh })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    await h.batch.start()
    expect(h.send.mock.calls[0][0][0]).toBe(fresh[0])
  })
  it('确认时取不到账号 → 不发', async () => {
    const h = setup()
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    account = null
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: LOGIN_ABNORMAL_TEXT })
    expect(h.send).not.toHaveBeenCalled()
  })
  it('确认之后、发出之前换了账号 → beforeSend 拦下', async () => {
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { account = 'u2'; if (!o.beforeSend()) throw new ApiError('write_blocked', 'x'); return { batch_id: 'B1' } })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: ACCOUNT_CHANGED_TEXT })
    expect(locked(P3)).toBe(false)
  })
  it('写锁的账号（会话代次）变了 → beforeSend 拦下', async () => {
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { acct = { user: 'u1', gen: 2 }; if (!o.beforeSend()) throw new ApiError('write_blocked', '发送前复核未通过'); return { batch_id: 'B1' } })
    const h = setup({ send })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toMatchObject({ kind: 'not-sent' })
    expect(h.query).not.toHaveBeenCalled()
  })
})

describe('abort：页面卸载', () => {
  it('还没发出：beforeSend 拦下，不发', async () => {
    let before: boolean | null = null
    const send = vi.fn<BatchSender>(async (_p, _q, o) => { before = o.beforeSend(); if (!before) throw new ApiError('write_blocked', 'x'); return { batch_id: 'B1' } })
    const h = setup({ send, refreshProjects: async () => { h.batch.abort(); return [P3] } })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect(await h.batch.start()).toEqual({ kind: 'not-sent', reason: TEXT.aborted })
    expect(send).not.toHaveBeenCalled()
    expect(before).toBeNull()
    expect(locked(P3)).toBe(false)
  })
  it('确认框还开着就卸载：回到空闲', () => {
    const h = setup()
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    h.batch.abort()
    expect(h.batch.getState().phase).toBe('idle')
  })
  it('已经发出：停止轮询；锁不提前放，到 35 秒由定时器放', async () => {
    vi.useFakeTimers()
    const h = setup({ now: undefined, sleep: undefined, replies: [() => { h.batch.abort(); return { records: [rec('p3', 1)] } }] })
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    const done = h.batch.start()
    await vi.advanceTimersByTimeAsync(RECORD_FIRST_MS + 10)
    expect(await done).toMatchObject({ kind: 'sent' })
    expect(h.query).toHaveBeenCalledTimes(1)
    expect(locked(P3)).toBe(true)
    await vi.advanceTimersByTimeAsync(RECORD_WINDOW_MS - RECORD_FIRST_MS - 20)
    expect(locked(P3)).toBe(true)
    await vi.advanceTimersByTimeAsync(20)
    expect(locked(P3)).toBe(false)
  })
  it('卸载后控制器还能再用（StrictMode 先卸再装）', async () => {
    const h = setup()
    h.batch.abort()
    h.batch.prepare(['p3'], { roomSwitch: 1 })
    expect((await h.batch.start()).kind).toBe('sent')
  })
})

describe('日志与文案', () => {
  it('日志只有事件、代码、字段名、项目编号；没有批次号、记录内容、下发的值', async () => {
    const h = setup({ replies: [{ records: [rec('p3', 3, { message: '屏忙-SECRET' })] }] })
    h.batch.prepare(['p3'], { roomTemp: 26.5 })
    await h.batch.start()
    expect(h.logs.map((l) => l.event)).toEqual(['confirm', 'send', 'sent', 'records'])
    const text = JSON.stringify(h.logs)
    for (const bad of ['B1', 'SECRET', '26.5', 'p3', 'u1']) expect(text).not.toContain(bad)
    expect(text).toContain('221031001')
    expect(text).toContain('roomTemp')
  })
  it('统一控制的文案里没有回读、核对、「结果未知」一类的说法（12/8 需求）', () => {
    const all = [...Object.values(TEXT).map((v) => (typeof v === 'function' ? (v as (...a: never[]) => string)(...([{ min: 16, max: 30, step: 0.5 }] as never[])) : v)), ...Object.values(RESULT_LABEL), REFRESH_FAILED_TEXT, ACCOUNT_CHANGED_TEXT, LOGIN_ABNORMAL_TEXT, LOCK_BUSY_TEXT]
    for (const t of all) expect(t, t).not.toMatch(/核对|验证|结果未知|无法确认|回读|已生效|未变化|暂未变化/)
  })
})
