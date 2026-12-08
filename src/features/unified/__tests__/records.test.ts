// 执行记录（unified-ctrls-records）的解析与按批次取数：只注入查询函数，不发任何请求。
import { describe, expect, it, vi } from 'vitest'
import {
  cleanMessage, rawMessage, fetchBatch, fetchLatestBatch, hasPending, normalizeResult, RECORD_MAX_PAGES, RECORD_PAGE_SIZE, RESULT_LABEL, resultLabel, toRecordRows, utcToBeijing,
  type RecordFilter,
} from '../records'

/** 真实接口的记录形状（12/8 测试环境读到的字段） */
const rec = (result: unknown, extra: Record<string, unknown> = {}) => ({
  id: 'r1', batch_id: 'B1', project_id: 'p1', project_name: '测试项目0829', project_code: '240829001', result, operate_time: '2026-12-08 01:09:00',
  operator_id: 'u1', operator_name: '测试', ...extra,
})

describe('normalizeResult', () => {
  it.each([
    [1, 'pending'], [2, 'success'], [3, 'failure'], [4, 'timeout'], ['2', 'success'],
    ['RESULT_WAITING', 'pending'], ['PENDING', 'pending'], ['UNIFIED_CTRLS_RESULT_SUCCESS', 'success'], ['RESULT_FAILED', 'failure'], ['FAIL', 'failure'], ['RESULT_TIMEOUT', 'timeout'],
    [0, 'unknown'], [undefined, 'unknown'], [null, 'unknown'], [5, 'unknown'], ['SUCCESSFUL', 'unknown'], ['', 'unknown'], [true, 'unknown'],
  ])('%s → %s', (v, want) => expect(normalizeResult(v)).toBe(want))
})

describe('operate_time：后端 11/26 确认是 UTC（不带时区），前端转北京时间', () => {
  it('01:09:00（UTC）显示成 09:09:00', () => expect(utcToBeijing('2026-11-26 01:09:00')).toBe('2026-11-26 09:09:00'))
  it('跨天', () => expect(utcToBeijing('2026-11-25 20:30:05')).toBe('2026-11-26 04:30:05'))
  it.each([undefined, '', '2026-11-26T01:09:00Z', '2026-13-01 00:00:00', '2026-11-26 25:00:00', '2026-11-26 01:30:75', 123])('格式不对（%s）→ null', (v) => expect(utcToBeijing(v)).toBeNull())
})

describe('rawMessage：记录里的原因原样显示', () => {
  it('不截断、不合并空白和换行，只去首尾空白；不是字符串按空', () => {
    const long = '故障原因'.repeat(30)
    expect(rawMessage(long)).toBe(long)
    expect(rawMessage('  第一行\n  第二行  有空格 \n')).toBe('第一行\n  第二行  有空格')
    expect(rawMessage(3)).toBe('')
    expect(rawMessage(undefined)).toBe('')
  })
  it('toRecordRows 的 message 用它：120 字的原因完整保留', () => {
    const long = '故障原因'.repeat(30)
    expect(toRecordRows({ records: [{ id: 'r', batch_id: 'B', project_id: 'p', result: 3, message: long + '\n第二行' }] })[0].message).toBe(long + '\n第二行')
  })
})

describe('cleanMessage', () => {
  it('去控制字符、合并空白、截断 80 字', () => {
    expect(cleanMessage('a\u0000b\n  c')).toBe('a b c')
    expect(cleanMessage('长'.repeat(100))).toBe('长'.repeat(80) + '…')
    expect(cleanMessage(3)).toBe('')
  })
})

describe('toRecordRows：记录原样成行', () => {
  it('四种状态、原因、时间（UTC → 北京时间）', () => {
    expect(toRecordRows({ records: [rec(2), rec(3, { id: 'r2', project_id: 'p2', message: '控制屏未连接' })], total: '2' })).toEqual([
      { id: 'r1', batchId: 'B1', projectId: 'p1', projectName: '测试项目0829', projectCode: '240829001', operatorId: 'u1', result: 'success', rawResult: '2', message: '', at: '2026-12-08 09:09:00' },
      { id: 'r2', batchId: 'B1', projectId: 'p2', projectName: '测试项目0829', projectCode: '240829001', operatorId: 'u1', result: 'failure', rawResult: '3', message: '控制屏未连接', at: '2026-12-08 09:09:00' },
    ])
  })
  it('空回包 {}、records 不是数组、条目不是对象 → 没有行', () => {
    expect(toRecordRows({})).toEqual([])
    expect(toRecordRows({ records: 'x' })).toEqual([])
    expect(toRecordRows(null)).toEqual([])
    expect(toRecordRows({ records: [null, 3, rec(1)] })).toHaveLength(1)
  })
  it('时间格式不对 → at 为 null；名称去控制字符', () => {
    expect(toRecordRows({ records: [rec(2, { operate_time: 'x', project_name: 'a\u0000b' })] })[0]).toMatchObject({ at: null, projectName: 'a b' })
  })
})

describe('状态显示：只有后端的四种，认不出的照原值', () => {
  it('四种', () => expect(RESULT_LABEL).toEqual({ pending: '等待中', success: '成功', failure: '失败', timeout: '超时' }))
  it.each([[1, '等待中'], [2, '成功'], [3, '失败'], [4, '超时'], [7, '7'], ['RESULT_X', 'RESULT_X'], [undefined, '—'], [0, '0']])('%s → %s', (v, want) => {
    expect(resultLabel(toRecordRows({ records: [rec(v)] })[0])).toBe(want)
  })
  it('任何状态的显示里都没有前端自己的判断词', () => {
    for (const v of [1, 2, 3, 4, 0, 9, 'X', undefined]) expect(resultLabel(toRecordRows({ records: [rec(v)] })[0])).not.toMatch(/核对|验证|未知|生效|未变化/)
  })
  it('hasPending', () => {
    expect(hasPending(toRecordRows({ records: [rec(2), rec(1)] }))).toBe(true)
    expect(hasPending(toRecordRows({ records: [rec(2), rec(4), rec(3)] }))).toBe(false)
    expect(hasPending([])).toBe(false)
  })
})

const sig = () => new AbortController().signal

describe('fetchBatch：按批次号分页取完', () => {
  it('一页取完：请求带 batch_id 和分页；别的批次的条目不要', async () => {
    const query = vi.fn(async (_f: RecordFilter) => ({ records: [rec(2), rec(2, { id: 'x', batch_id: 'B0' })], total: '2' }))
    expect((await fetchBatch('B1', sig(), query)).map((r) => r.id)).toEqual(['r1'])
    expect(query.mock.calls.map((c) => c[0])).toEqual([{ page_options: { page: 1, limit: RECORD_PAGE_SIZE }, batch_id: 'B1' }])
  })
  it('多页：按 total 翻到取完', async () => {
    const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => rec(2, { id: `r${from + i}`, project_id: `p${from + i}` }))
    const query = vi.fn(async (f: RecordFilter) => (f.page_options.page === 1 ? { records: page(RECORD_PAGE_SIZE, 0), total: String(RECORD_PAGE_SIZE + 3) } : { records: page(3, RECORD_PAGE_SIZE), total: String(RECORD_PAGE_SIZE + 3) }))
    expect(await fetchBatch('B1', sig(), query)).toHaveLength(RECORD_PAGE_SIZE + 3)
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('后端不给 total：取到不满一页为止；一直是满页也不超过页数上限', async () => {
    const full = Array.from({ length: RECORD_PAGE_SIZE }, (_, i) => rec(2, { id: `r${i}` }))
    const query = vi.fn(async (_f: RecordFilter) => ({ records: full }))
    await fetchBatch('B1', sig(), query)
    expect(query).toHaveBeenCalledTimes(RECORD_MAX_PAGES)
  })
  it('查询失败照原样抛出（由调用方决定怎么提示）', async () => {
    await expect(fetchBatch('B1', sig(), async () => { throw new Error('boom') })).rejects.toThrow('boom')
  })
})

describe('fetchLatestBatch：当前账号最近一批', () => {
  it('先按操作人取最近一条，再按它的批次号取整批', async () => {
    const query = vi.fn(async (f: RecordFilter) => (f.operator_id ? { records: [rec(2, { batch_id: 'B9' })], total: '40' } : { records: [rec(2, { batch_id: 'B9' }), rec(4, { id: 'r2', batch_id: 'B9', project_id: 'p2' })], total: '2' }))
    const got = await fetchLatestBatch('u1', sig(), query)
    expect(got).toMatchObject({ batchId: 'B9' })
    expect(got!.rows.map((r) => r.result)).toEqual(['success', 'timeout'])
    expect(query.mock.calls.map((c) => c[0])).toEqual([
      { page_options: { page: 1, limit: 1 }, operator_id: 'u1' },
      { page_options: { page: 1, limit: RECORD_PAGE_SIZE }, batch_id: 'B9' },
    ])
  })
  it('没有记录 → null；没有操作人 → 不查', async () => {
    const query = vi.fn(async (_f: RecordFilter) => ({}))
    expect(await fetchLatestBatch('u1', sig(), query)).toBeNull()
    expect(await fetchLatestBatch('', sig(), query)).toBeNull()
    expect(query).toHaveBeenCalledTimes(1)
  })
  it('接口返回的是别人的记录（没按操作人过滤）→ 不显示', async () => {
    const query = vi.fn(async (_f: RecordFilter) => ({ records: [rec(2, { operator_id: 'someone-else' })] }))
    expect(await fetchLatestBatch('u1', sig(), query)).toBeNull()
    expect(query).toHaveBeenCalledTimes(1)
  })
})
