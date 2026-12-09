// 筛选条件 → 接口的起止毫秒。口径：按故障开始时间，北京时间，起止日期都含当天。
import { describe, expect, it } from 'vitest'
import { bjTime } from '@/lib/bjTime'
import { bjDate, bjDayStart, DAY_MS, OPEN_START, timeWindow, type AlarmFilter } from '../filter'

const TODAY = '2026-12-09'
const f = (x: Partial<AlarmFilter>): AlarmFilter => ({ project: '', ended: 'all', range: 'all', from: '', to: '', ...x })
const show = (w: ReturnType<typeof timeWindow>) => (w && w !== 'invalid' ? [bjTime(w.start), bjTime(w.end)] : w)

describe('北京时间的日期', () => {
  it('某天 0 点：UTC 是前一天 16 点；跨年、闰日都对', () => {
    expect(bjDayStart('2026-12-09')).toBe(Date.UTC(2026, 11, 8, 16))
    expect(bjTime(bjDayStart('2027-01-01')!)).toBe('2027-01-01 00:00:00')
    expect(bjTime(bjDayStart('2028-02-29')!)).toBe('2028-02-29 00:00:00')
  })
  it('不是合法日期返回 null', () => {
    for (const bad of ['', '2026-2-3', '2026-02-30', '2026-13-01', '2027-02-29', 'abcd-ef-gh', '2026-12-09T00:00']) expect(bjDayStart(bad)).toBeNull()
  })
  it('毫秒 → 北京时间的日期：UTC 16 点以后算第二天', () => {
    expect(bjDate(Date.UTC(2026, 11, 8, 15, 59, 59))).toBe('2026-12-08')
    expect(bjDate(Date.UTC(2026, 11, 8, 16))).toBe('2026-12-09')
  })
})

describe('时间范围', () => {
  it('全部：不限时间', () => {
    expect(timeWindow(f({ range: 'all', from: '2026-01-01', to: '2026-01-02' }), TODAY)).toBeNull()
  })
  it('今天：今天 0 点到 23:59:59.999', () => {
    const w = timeWindow(f({ range: 'today' }), TODAY)
    expect(show(w)).toEqual(['2026-12-09 00:00:00', '2026-12-09 23:59:59'])
    expect(w !== null && w !== 'invalid' && w.end - w.start).toBe(DAY_MS - 1)
  })
  it('近 7 天 / 近 30 天：含今天往前数 7 / 30 个自然日', () => {
    expect(show(timeWindow(f({ range: '7d' }), TODAY))).toEqual(['2026-12-03 00:00:00', '2026-12-09 23:59:59'])
    expect(show(timeWindow(f({ range: '30d' }), TODAY))).toEqual(['2026-11-10 00:00:00', '2026-12-09 23:59:59'])
  })
  it('自定义：起止都含当天；同一天也行', () => {
    expect(show(timeWindow(f({ range: 'custom', from: '2026-11-01', to: '2026-11-30' }), TODAY))).toEqual(['2026-11-01 00:00:00', '2026-11-30 23:59:59'])
    expect(show(timeWindow(f({ range: 'custom', from: '2026-11-05', to: '2026-11-05' }), TODAY))).toEqual(['2026-11-05 00:00:00', '2026-11-05 23:59:59'])
  })
  it('自定义只填开始：到今天结束为止；开始比今天晚就到开始那天结束', () => {
    expect(show(timeWindow(f({ range: 'custom', from: '2026-12-01' }), TODAY))).toEqual(['2026-12-01 00:00:00', '2026-12-09 23:59:59'])
    expect(show(timeWindow(f({ range: 'custom', from: '2026-12-20' }), TODAY))).toEqual(['2026-12-20 00:00:00', '2026-12-20 23:59:59'])
  })
  it('自定义只填结束：开始用 1（接口里 0 等于没传，两个参数必须一起生效）', () => {
    const w = timeWindow(f({ range: 'custom', to: '2026-11-30' }), TODAY)
    expect(w).toEqual({ start: OPEN_START, end: bjDayStart('2026-12-01')! - 1 })
    expect(OPEN_START).toBe(1)
  })
  it('1970 年以前的开始日期（日期框改年份的中间值）：开始按 1 算，不发负数', () => {
    expect(timeWindow(f({ range: 'custom', from: '1970-01-01', to: '2026-11-30' }), TODAY)).toEqual({ start: OPEN_START, end: bjDayStart('2026-12-01')! - 1 })
    expect(timeWindow(f({ range: 'custom', from: '0002-12-09' }), TODAY)).toEqual({ start: OPEN_START, end: bjDayStart('2026-12-10')! - 1 })
    expect(timeWindow(f({ range: 'custom', from: '0002-12-09', to: '0003-01-01' }), TODAY)).toBe('invalid')
  })
  it('自定义两头都没填：不限时间', () => {
    expect(timeWindow(f({ range: 'custom' }), TODAY)).toBeNull()
  })
  it('起晚于止、日期不合法：invalid（不查询）', () => {
    expect(timeWindow(f({ range: 'custom', from: '2026-12-02', to: '2026-12-01' }), TODAY)).toBe('invalid')
    expect(timeWindow(f({ range: 'custom', from: '2026-02-30', to: '2026-12-01' }), TODAY)).toBe('invalid')
    expect(timeWindow(f({ range: 'custom', from: '2026-12-01', to: 'x' }), TODAY)).toBe('invalid')
    expect(timeWindow(f({ range: 'today' }), 'not-a-date')).toBe('invalid')
  })
  it('起止都是 13 位毫秒的整数', () => {
    for (const range of ['today', '7d', '30d'] as const) {
      const w = timeWindow(f({ range }), TODAY)
      if (!w || w === 'invalid') throw new Error('应该有范围')
      for (const v of [w.start, w.end]) expect(String(v)).toMatch(/^\d{13}$/)
    }
  })
})
