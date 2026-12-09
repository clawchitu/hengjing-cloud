// 报警字段映射与查询口径。假接口，不连任何真实服务。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toAlarm, toAlarmPage, type RawAlarm } from '../model'
import { fetchAlarmList, fetchOngoing } from '../source'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/api/http', async (orig) => ({ ...(await orig<object>()), request }))
vi.mock('@/api/config', async (orig) => ({ ...(await orig<object>()), isMockMode: () => false }))

interface Body { page_options: { page: number; limit: number }; only_integrated?: true; project_id?: string; only_ongoing?: true; start_time?: number; end_time?: number }
const T = 1_790_000_000_000
/** n 条报警，从新到旧；ended(i) 为 true 的已结束 */
const make = (n: number, ended: (i: number) => boolean): RawAlarm[] =>
  Array.from({ length: n }, (_, i) => ({ id: `a${i}`, project_id: 'p1', timestamp: String(T - i * 1000), ...(ended(i) ? { end_timestamp: String(T) } : {}) }))
/** 假后端：supports=false 时忽略 only_ongoing */
function backend(list: RawAlarm[], supports: boolean) {
  request.mockImplementation(async (_p: string, { body }: { body: Body }) => {
    const hit = list.filter((a) => !(supports && body.only_ongoing) || !a.end_timestamp)
    const { page, limit } = body.page_options
    return hit.length ? { device_alarm_entities: hit.slice((page - 1) * limit, page * limit), total: String(hit.length) } : {}
  })
}
const bodies = () => request.mock.calls.map((c) => c[1].body as Body)
beforeEach(() => { request.mockReset() })

describe('字段映射', () => {
  it('毫秒字符串；结束时间缺失或 0 都是没结束，处理状态不参与', () => {
    const end = (x: object) => toAlarm({ id: 'x', timestamp: String(T), ...x }, 0).end
    expect(end({ end_timestamp: String(T + 5) })).toBe(T + 5)
    expect(end({})).toBeNull()
    expect(end({ end_timestamp: '0' })).toBeNull()
    expect(end({ end_timestamp: 0, status: 3 })).toBeNull()
  })
  it('缺内容、设备显示「—」', () => {
    expect(toAlarm({}, 2)).toEqual({ key: '#2', projectId: '', device: '—', content: '—', start: null, end: null })
  })
  it('{} 是空列表；格式不对、条数对不上、坏时间报错，不当成没有', () => {
    expect(toAlarmPage({})).toEqual({ rows: [], total: 0 })
    for (const bad of [null, '', { total: 'x' }, { device_alarm_entities: {} }, { device_alarm_entities: [{}] }, { device_alarm_entities: [{ end_timestamp: 'x' }], total: '1' }]) expect(() => toAlarmPage(bad as never)).toThrow()
  })
})

describe('当前存在的故障', () => {
  it('带 only_ongoing，服务端分页', async () => {
    backend(make(100, (i) => i % 2 === 1), true)
    const r = await fetchOngoing('p1', 2)
    expect(r).toMatchObject({ page: 2, total: 50 })
    expect(r.rows.map((a) => a.key)).toEqual(Array.from({ length: 20 }, (_, i) => `a${40 + i * 2}`))
    expect(bodies()).toEqual([{ page_options: { page: 2, limit: 20 }, only_integrated: true, project_id: 'p1', only_ongoing: true }])
  })
  it('没有故障：空列表；所有项目不带 project_id', async () => {
    backend(make(5, () => true), true)
    expect(await fetchOngoing(null, 1)).toMatchObject({ rows: [], total: 0 })
    expect(bodies()).toEqual([{ page_options: { page: 1, limit: 20 }, only_integrated: true, only_ongoing: true }])
  })
  it('返回里有带结束时间的：报错，只请求一次', async () => {
    backend(make(120, (i) => i === 3), false)
    await expect(fetchOngoing('p1', 1)).rejects.toThrow('已结束')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('返回别的项目、有总数没列表：都报错', async () => {
    backend(make(3, () => false), true)
    await expect(fetchOngoing('p2', 1)).rejects.toThrow('其他项目')
    request.mockResolvedValue({ total: '3' })
    await expect(fetchOngoing('p1', 1)).rejects.toThrow('不完整')
  })
  it('停在的那页没了：退到最后一页', async () => {
    backend(make(25, () => false), true)
    const r = await fetchOngoing('p1', 4)
    expect([r.page, r.rows.length, r.total]).toEqual([2, 5, 25])
  })
  it('空页省略了 total：回第 1 页确认，不当成没有', async () => {
    const a = make(5, () => false)
    request.mockImplementation(async (_p: string, { body }: { body: Body }) => (body.page_options.page === 1 ? { device_alarm_entities: a, total: '5' } : {}))
    expect(await fetchOngoing('p1', 4)).toMatchObject({ page: 1, total: 5 })
  })
})

it('所有项目：不带项目和 only_ongoing，已结束的也在', async () => {
  backend(make(45, (i) => i % 2 === 0), true)
  const r = await fetchAlarmList({ projectId: null, ongoing: false, window: null }, 3)
  expect([r.page, r.rows.length, r.total]).toEqual([3, 5, 45])
  expect(bodies()).toEqual([{ page_options: { page: 3, limit: 20 }, only_integrated: true }])
})

describe('筛选参数（全部交给接口）', () => {
  const W = { start: T - 10_000, end: T }
  /** 假后端按测试服实测的口径筛：项目精确匹配；only_ongoing；开始时间在 [start_time, end_time]，两个都给才生效 */
  function filtering(list: RawAlarm[]) {
    request.mockImplementation(async (_p: string, { body }: { body: Body }) => {
      const hit = list.filter((a) => (!body.project_id || a.project_id === body.project_id) && (!body.only_ongoing || !a.end_timestamp)
        && (!body.start_time || !body.end_time || (Number(a.timestamp) >= body.start_time && Number(a.timestamp) <= body.end_time)))
      const { page, limit } = body.page_options
      return hit.length ? { device_alarm_entities: hit.slice((page - 1) * limit, page * limit), total: String(hit.length) } : {}
    })
  }
  it('时间：start_time、end_time 一起传，13 位毫秒的数字；总数和分页跟着筛选走', async () => {
    filtering(make(60, () => true)) // 每条相隔 1 秒，范围内是最新的 11 条（含两头）
    const r = await fetchAlarmList({ projectId: null, ongoing: false, window: W }, 1)
    expect([r.total, r.rows.length]).toEqual([11, 11])
    expect(bodies()).toEqual([{ page_options: { page: 1, limit: 20 }, only_integrated: true, start_time: W.start, end_time: W.end }])
    expect(typeof bodies()[0].start_time).toBe('number')
    expect(String(bodies()[0].start_time)).toMatch(/^\d{13}$/)
  })
  it('三个条件叠加：project_id + only_ongoing + 时间', async () => {
    filtering([...make(30, (i) => i % 2 === 0), { id: 'other', project_id: 'p9', timestamp: String(T) }])
    const r = await fetchAlarmList({ projectId: 'p1', ongoing: true, window: W }, 1)
    expect(r.rows.map((a) => a.key)).toEqual(['a1', 'a3', 'a5', 'a7', 'a9'])
    expect(bodies()).toEqual([{ page_options: { page: 1, limit: 20 }, only_integrated: true, project_id: 'p1', only_ongoing: true, start_time: W.start, end_time: W.end }])
  })
  it('不筛的条件不带对应参数（不发 only_ongoing: false、空的 project_id、单独一个时间）', async () => {
    filtering(make(3, () => true))
    await fetchAlarmList({ projectId: 'p1', ongoing: false, window: null }, 1)
    expect(Object.keys(bodies()[0]).sort()).toEqual(['only_integrated', 'page_options', 'project_id'])
  })
  it('筛了时间，返回里有开始时间在范围之外的：报错，不当成筛选结果；没有开始时间的不判', async () => {
    backend(make(30, () => true), true) // 这个假后端不认时间参数
    await expect(fetchAlarmList({ projectId: null, ongoing: false, window: W }, 1)).rejects.toThrow('时间范围之外')
    request.mockResolvedValue({ device_alarm_entities: [{ id: 'x', project_id: 'p1' }, { id: 'y', project_id: 'p1', timestamp: String(W.start) }, { id: 'z', project_id: 'p1', timestamp: String(W.end) }], total: '3' })
    expect((await fetchAlarmList({ projectId: null, ongoing: false, window: W }, 1)).rows).toHaveLength(3)
  })
  it('筛了项目（不筛未结束），返回别的项目的：报错', async () => {
    backend(make(3, () => true), true)
    await expect(fetchAlarmList({ projectId: 'p2', ongoing: false, window: null }, 1)).rejects.toThrow('其他项目')
  })
  it('筛选后一条也没有：空列表，不报错', async () => {
    filtering(make(5, () => true))
    expect(await fetchAlarmList({ projectId: null, ongoing: true, window: W }, 1)).toMatchObject({ rows: [], total: 0, page: 1 })
  })
})
