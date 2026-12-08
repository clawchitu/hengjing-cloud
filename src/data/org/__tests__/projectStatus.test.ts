import { describe, expect, it } from 'vitest'
import { toProject } from '../map'
import { filterLifeView, lastOfflineSec, minFilterLife, offlineDuration } from '../projectStatus'

describe('滤网寿命（M7）', () => {
  it('取各条 life 的最小值，负数也算', () => {
    expect(minFilterLife([{ life: 100 }, { life: 6 }, { life: 27 }])).toBe(6)
    expect(minFilterLife([{ life: 100 }, { life: -3 }])).toBe(-3)
    expect(minFilterLife([{ life: '40' }, { life: 90 }])).toBe(40)
  })
  it('没有 life 的条目跳过，取其余的最小值；全都没有为 null，不当成 0（后端 12/8 答复）', () => {
    expect(minFilterLife([{ name: '滤网甲', type: 1 }])).toBeNull()
    expect(minFilterLife([{ life: 100 }, { name: '滤网乙' }, { life: 80 }])).toBe(80)
    expect(minFilterLife([{ life: 0 }, { life: 80 }])).toBe(0)
    expect(minFilterLife([{ life: -3 }, {}])).toBe(-3)
  })
  it('没有 filter_life、不是数组、空数组、没有一条可用：null', () => {
    for (const v of [undefined, null, {}, 'x', [], [null], [{ life: 'abc' }], [{ life: '' }], [{ life: 65536 }]]) expect(minFilterLife(v), JSON.stringify(v)).toBeNull()
  })
  it('不可用的条目跳过，不影响其他条目', () => {
    expect(minFilterLife([null, { life: 'abc' }, { life: 65536 }, { life: 50 }])).toBe(50)
  })
  it('显示：带 %；≤ 0 标红；没有数据为 --，不标红', () => {
    expect(filterLifeView(1)).toEqual({ text: '1%', expired: false })
    expect(filterLifeView(0)).toEqual({ text: '0%', expired: true })
    expect(filterLifeView(-3)).toEqual({ text: '-3%', expired: true })
    expect(filterLifeView(null)).toEqual({ text: '--', expired: false })
    expect(filterLifeView(undefined)).toEqual({ text: '--', expired: false })
  })
})

describe('离线时长（M8）', () => {
  const NOW = Date.parse('2026-01-15T10:00:00+08:00')
  const H = 3600
  const ago = (sec: number, online = false) => offlineDuration({ online, lastOffline: NOW / 1000 - sec }, NOW)
  it('向下取整到小时；不满 1 小时为「不足1小时」；整天不写 0 小时', () => {
    expect(ago(0)).toBe('不足1小时')
    expect(ago(H - 1)).toBe('不足1小时')
    expect(ago(H)).toBe('1小时')
    expect(ago(24 * H - 1)).toBe('23小时')
    expect(ago(24 * H)).toBe('1天')
    expect(ago(73 * H - 1)).toBe('3天')
    expect(ago(77 * H)).toBe('3天5小时')
    expect(ago(400 * 24 * H + 23 * H)).toBe('400天23小时')
  })
  it('缺失、比现在还晚：没有时长', () => {
    expect(offlineDuration({ online: false }, NOW)).toBe('')
    expect(ago(-1)).toBe('')
  })
  it('在线项目带着 last_offline 也不显示', () => expect(ago(77 * H, true)).toBe(''))
  it('last_offline 是秒的字符串；缺失、0、非法为 undefined；毫秒不猜，按未来处理', () => {
    expect(lastOfflineSec('1768442400')).toBe(1768442400)
    for (const v of [undefined, null, '', '0', 0, '-1', 'abc', {}]) expect(lastOfflineSec(v), JSON.stringify(v)).toBeUndefined()
    expect(offlineDuration({ online: false, lastOffline: lastOfflineSec(String(NOW - 77 * H * 1000)) }, NOW)).toBe('')
  })
})

it('toProject 映射两个字段', () => {
  expect(toProject({ id: 'a', filter_life: [{ life: 9 }, { life: 5 }], last_offline: '1768442400' })).toMatchObject({ filterLife: 5, lastOffline: 1768442400 })
  expect(toProject({ id: 'b' })).toMatchObject({ filterLife: null, lastOffline: undefined })
})
