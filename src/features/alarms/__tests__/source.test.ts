// 报警字段映射与查询口径。假接口，不连任何真实服务。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toAlarm, toAlarmPage, type RawAlarm } from '../model'
import { fetchAlarms, fetchOngoing } from '../source'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/api/http', async (orig) => ({ ...(await orig<object>()), request }))
vi.mock('@/api/config', async (orig) => ({ ...(await orig<object>()), isMockMode: () => false }))

interface Body { page_options: { page: number; limit: number }; project_id?: string; only_ongoing?: true }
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
    expect(bodies()).toEqual([{ page_options: { page: 2, limit: 20 }, project_id: 'p1', only_ongoing: true }])
  })
  it('没有故障：空列表；所有项目不带 project_id', async () => {
    backend(make(5, () => true), true)
    expect(await fetchOngoing(null, 1)).toMatchObject({ rows: [], total: 0 })
    expect(bodies()).toEqual([{ page_options: { page: 1, limit: 20 }, only_ongoing: true }])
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
  const r = await fetchAlarms(3)
  expect([r.page, r.rows.length, r.total]).toEqual([3, 5, 45])
  expect(bodies()).toEqual([{ page_options: { page: 3, limit: 20 } }])
})
