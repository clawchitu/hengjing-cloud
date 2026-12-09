// 操作日志：后端实体 → 页面行。形状取自 12/8 真实测试环境摸底（已去掉名称、电话等）。
import { describe, expect, it } from 'vitest'
import { pagerItems } from '@/components/pager'
import { mockOperateLogs } from '@/mock/logs'
import { secondsToBeijing, toLogPage, toLogRow, toResult } from '../model'

describe('secondsToBeijing', () => {
  // 实测这条记录的 created_at 是 2026-12-03 07:35:35（UTC），北京时间差 8 小时
  it('秒级时间戳（字符串）→ 北京时间', () => expect(secondsToBeijing('1796283335')).toBe('2026-12-03 15:35:35'))
  it('数字也行', () => expect(secondsToBeijing(1796283335)).toBe('2026-12-03 15:35:35'))
  it('UTC 跨天：北京时间是第二天', () => expect(secondsToBeijing(String(Date.UTC(2026, 10, 30, 16, 0, 1) / 1000))).toBe('2026-12-01 00:00:01'))
  it.each([undefined, null, '', '0', 0, -5, 'abc', '12.5', '1e9', {}, NaN, '99999999999999999999', '1796283335000', 1796283335000])('缺失、0、不合法、毫秒值（%s）→ null，不显示成 1970 年', (v) => expect(secondsToBeijing(v)).toBeNull())
})

describe('toResult', () => {
  it('1 成功、2 失败', () => { expect(toResult(1)).toBe('ok'); expect(toResult(2)).toBe('fail') })
  it.each([undefined, null, 0, 3, -1, '1', '2', true])('缺失或其它值（%s）→ 未知', (v) => expect(toResult(v)).toBe('unknown'))
})

describe('toLogRow', () => {
  const RAW = {
    id: '6b111bc7f4f1156a1f76f32b', created_at: '2026-12-03 07:35:35', project_id: '6aa3a0ade8f3372b86b15b05', log_type: 3, operate_time: '1796283335',
    user_id: '000000000000000000000000', operate_device: 8,
    content: [
      { device_id: '1514027092', device_name: 'TXFS500', content: '打开TXFS500', result: 1 },
      { device_id: '1514027092', device_name: 'TXFS500', content: '设置TXFS500露点温度为：0.0' },
      { device_id: '1514027092', device_name: 'TXFS500', content: '设置TXFS500风速为：低', result: 1 },
    ],
  }
  it('实测形状：时间取 operate_time（不是 created_at），没有 user_name → 空，内容原样，没有 result → 未知', () => {
    expect(toLogRow(RAW, 0)).toEqual({
      id: '6b111bc7f4f1156a1f76f32b', time: '2026-12-03 15:35:35', userName: '', projectId: '6aa3a0ade8f3372b86b15b05', hasFail: false,
      items: [
        { text: '打开TXFS500', result: 'ok', failReason: '' },
        { text: '设置TXFS500露点温度为：0.0', result: 'unknown', failReason: '' },
        { text: '设置TXFS500风速为：低', result: 'ok', failReason: '' },
      ],
    })
  })
  it('内容不拼设备名、不拼设定值', () => {
    const r = toLogRow({ content: [{ device_name: '客厅面板', value: '26', content: '温度', result: 1 }] }, 0)
    expect(r.items[0].text).toBe('温度')
  })
  it('内容原样保留：首尾空白、中间的空格和换行都不动；纯空白也原样（页面按空内容显示「—」）', () => {
    const r = toLogRow({ content: [{ content: '  操作  ', result: 1 }, { content: '第一行\n 第二行', result: 1 }, { content: '   ', result: 1 }] }, 0)
    expect(r.items.map((i) => i.text)).toEqual(['  操作  ', '第一行\n 第二行', '   '])
  })
  it('失败带原因；失败没给原因为空串；成功时即使带了 fail_reason 也不取', () => {
    const r = toLogRow({ content: [{ content: 'a', result: 2, fail_reason: '设备离线' }, { content: 'b', result: 2 }, { content: 'c', result: 1, fail_reason: 'x' }] }, 0)
    expect(r.items.map((i) => i.failReason)).toEqual(['设备离线', '', ''])
    expect(r.hasFail).toBe(true)
  })
  it.each([[undefined], [null], ['x'], [{}]])('content 缺失或不是数组（%s）→ 没有操作项', (content) => {
    expect(toLogRow({ content } as never, 0).items).toEqual([])
  })
  it('数组里有 null、内容不是字符串：不抛，按空内容、未知结果', () => {
    const r = toLogRow({ content: [null, { content: 5, result: '2' }] } as never, 0)
    expect(r.items).toEqual([{ text: '', result: 'unknown', failReason: '' }, { text: '', result: 'unknown', failReason: '' }])
  })
  it('没有 id：用序号兜底，保证列表 key 稳定', () => expect(toLogRow({}, 7).id).toBe('row-7'))
  it('时间缺失 → null', () => expect(toLogRow({}, 0).time).toBeNull())
})

describe('toLogPage', () => {
  it('total 是字符串', () => expect(toLogPage({ entities: [{ id: 'a' }], total: '128' })).toMatchObject({ total: 128, rows: [{ id: 'a' }] }))
  it('没有记录时后端两个字段都省略：空列表、总数 0', () => expect(toLogPage({})).toEqual({ rows: [], total: 0 }))
  it.each([null, undefined])('回包为空（%s）', (raw) => expect(toLogPage(raw)).toEqual({ rows: [], total: 0 }))
  it.each(['abc', '-1', '1.5', {}])('total 不合法（%s）：退回本页条数', (total) => expect(toLogPage({ entities: [{}, {}], total } as never).total).toBe(2))
  it('entities 不是数组、里面有 null：不抛', () => {
    expect(toLogPage({ entities: 'x', total: '3' } as never)).toEqual({ rows: [], total: 3 })
    expect(toLogPage({ entities: [null, { id: 'a' }] } as never).rows.map((r) => r.id)).toEqual(['a'])
  })
})

describe('演示数据', () => {
  it('形状同真实接口：分页、total 是字符串、时间是秒级字符串', () => {
    const p1 = mockOperateLogs(1, 20), p3 = mockOperateLogs(3, 20), p4 = mockOperateLogs(4, 20)
    expect(p1.total).toBe('47'); expect(p1.entities).toHaveLength(20); expect(p3.entities).toHaveLength(7)
    expect(p4.entities).toBeUndefined()
    expect(typeof p1.entities![0].operate_time).toBe('string')
    const rows = toLogPage(p1).rows
    expect(rows.every((r) => r.time !== null)).toBe(true)
    // 从新到旧
    expect([...rows].map((r) => r.time)).toEqual([...rows].map((r) => r.time).sort().reverse())
  })
  it('按项目筛：project_id 精确匹配，total 跟着变；没有记录时两个字段都省略', () => {
    const r = mockOperateLogs(1, 100, 'PRJ-10241')
    expect(r.total).toBe('7')
    expect(r.entities!.every((e) => e.project_id === 'PRJ-10241')).toBe(true)
    expect(mockOperateLogs(1, 100, 'PRJ-1024')).toEqual({})
    expect(mockOperateLogs(1, 100, null).total).toBe('47')
  })
})

describe('pagerItems（分页按钮）', () => {
  it('不超过 9 页：每页一个按钮（原来的样子）', () => {
    expect(pagerItems(1, 1)).toEqual([1])
    expect(pagerItems(9, 5)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })
  it('页数多：首页、末页、当前页前后各 2 页，其余用 0（省略号）', () => {
    expect(pagerItems(50, 1)).toEqual([1, 2, 3, 0, 50])
    expect(pagerItems(50, 25)).toEqual([1, 0, 23, 24, 25, 26, 27, 0, 50])
    expect(pagerItems(50, 50)).toEqual([1, 0, 48, 49, 50])
  })
  it('只隔一页时直接画那一页，不画省略号', () => {
    expect(pagerItems(50, 4)).toEqual([1, 2, 3, 4, 5, 6, 0, 50])
    expect(pagerItems(50, 5)).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 50])
    expect(pagerItems(50, 46)).toEqual([1, 0, 44, 45, 46, 47, 48, 49, 50])
  })
  it('当前页越界也不出错', () => {
    expect(pagerItems(50, 60)).toEqual([1, 0, 50])
    expect(pagerItems(10, 0)).toEqual([1, 2, 0, 10])
  })
  it('页码不重复、升序', () => {
    for (let n = 10; n < 40; n++) for (let p = 1; p <= n; p++) {
      const real = pagerItems(n, p).filter((x) => x > 0)
      expect(real).toEqual([...new Set(real)].sort((a, b) => a - b))
      expect(real).toContain(p)
    }
  })
})
