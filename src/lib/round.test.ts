// 统计值一位小数的口径（docs/plan-v2.md 4.6）
import { describe, expect, it } from 'vitest'
import { fmtStat, round1, statTooltipValue } from './round'

describe('round1', () => {
  it.each([
    [22.25, 22.3, '22.3'],
    [22.35, 22.4, '22.4'],
    [22.449, 22.4, '22.4'],
    [0.04, 0, '0.0'],
    [-0.04, 0, '0.0'],
    [-0.25, -0.3, '-0.3'],
    [22.45, 22.5, '22.5'],
    [1.005, 1, '1.0'],
    [-0, 0, '0.0'],
    [1234.56, 1234.6, '1,234.6'],
  ])('%d → %d（显示 %s）', (v, n, s) => {
    expect(round1(v)).toBe(n) // toBe 区分 0 和 -0
    expect(fmtStat(v)).toBe(s)
  })

  it('0.05–99.95 每个正好一半的值都进位，float32 解码出来的也一样；负数对称', () => {
    for (let k = 0; k < 1000; k++) {
      const v = (k * 10 + 5) / 100, want = (k + 1) / 10
      for (const x of [v, Math.fround(v)]) {
        expect(round1(x)).toBe(want)
        expect(round1(-x)).toBe(-want)
      }
    }
  })

  it('舍过的值再舍不变', () => {
    for (let k = -1000; k <= 1000; k++) expect(round1(round1(k / 10))).toBe(round1(k / 10))
  })
})

it('提示框：断点显示「-」，不显示 NaN / null', () => {
  expect([22.25, 0, null, undefined, NaN].map(statTooltipValue)).toEqual(['22.3', '0.0', '-', '-', '-'])
})
