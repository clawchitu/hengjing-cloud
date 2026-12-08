// 202 滤网字段：filter_life 是天数（后端 11/25 答复第 10 条），filter_life_p 是 0–100 的百分比整数（后端 12/8 改，原来是 0–1 的比例）。
import { describe, expect, it } from 'vitest'
import { filterOf, hoursText } from '../filter'

describe('filterOf', () => {
  it('后端 12/8：filter_life_p 是百分比整数，100 就是 100%，97 就是 97%，不再乘 100', () => {
    expect(filterOf({ filterLife: 97, filterLifeP: 97 })).toEqual({ days: 97, percent: 97, level: 'ok' })
    expect(filterOf({ filterLife: 100, filterLifeP: 100 })).toEqual({ days: 100, percent: 100, level: 'ok' })
  })
  it('不做「1 当 100%」的兼容：1 就是 1%（红色档）', () => {
    expect(filterOf({ filterLifeP: 1 })).toMatchObject({ percent: 1, level: 'red' })
  })
  it('告警阈值按百分比：< 15 红，< 50 橙', () => {
    expect(filterOf({ filterLifeP: 72 })).toMatchObject({ percent: 72, level: 'ok' })
    expect(filterOf({ filterLifeP: 50 }).level).toBe('ok')
    expect(filterOf({ filterLifeP: 49 })).toMatchObject({ percent: 49, level: 'orange' })
    expect(filterOf({ filterLifeP: 15 }).level).toBe('orange')
    expect(filterOf({ filterLifeP: 14 })).toMatchObject({ percent: 14, level: 'red' })
  })
  it('0 是有效读数；65536、-100、超出 0–100、缺失按无数据', () => {
    expect(filterOf({ filterLife: 0, filterLifeP: 0 })).toEqual({ days: 0, percent: 0, level: 'red' })
    for (const p of [65536, -100, 100.5, 101, -1, NaN, undefined]) expect(filterOf({ filterLifeP: p })).toMatchObject({ percent: null, level: null })
    expect(filterOf({ filterLife: 65536 }).days).toBeNull()
    expect(filterOf({ filterLife: -5 }).days).toBeNull()
  })
})

describe('hoursText', () => {
  it('加千分位和单位；0 是有效读数', () => {
    expect(hoursText(1234)).toBe('1,234 小时')
    expect(hoursText(36)).toBe('36 小时')
    expect(hoursText(0)).toBe('0 小时')
    expect(hoursText(1234567)).toBe('1,234,567 小时')
  })
  it('-1、缺失、非有限数显示「—」', () => {
    for (const v of [-1, null, undefined, NaN, Infinity]) expect(hoursText(v)).toBe('—')
  })
})
