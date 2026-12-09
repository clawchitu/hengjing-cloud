// 演示数据的报警接口：筛选口径和测试服一致（features/alarms/filter.ts 开头）。
import { beforeEach, describe, expect, it } from 'vitest'
import { mockDeviceAlarms } from './alarms'
import { users } from './org'

const admin = users.hjadmin
const dealer = users.cosyhome
const all = (q: object, user = admin) => mockDeviceAlarms({ page_options: { page: 1, limit: 1000 }, ...q }, user).then((r) => r.device_alarm_entities ?? [])
beforeEach(() => { (globalThis as { __HJC_MOCK_ALARMS__?: string }).__HJC_MOCK_ALARMS__ = '' })

describe('演示报警的筛选', () => {
  it('时间：按开始时间，含两头；只给一个不生效', async () => {
    const list = await all({})
    const ts = list.map((a) => Number(a.timestamp)).sort((a, b) => a - b)
    const [lo, hi] = [ts[3], ts[10]]
    const hit = await all({ start_time: lo, end_time: hi })
    expect(hit).toHaveLength(8)
    expect(hit.every((a) => Number(a.timestamp) >= lo && Number(a.timestamp) <= hi)).toBe(true)
    expect(await all({ start_time: lo })).toHaveLength(list.length)
    expect(await all({ end_time: hi })).toHaveLength(list.length)
  })
  it('三个条件叠加；总数跟着筛选走', async () => {
    const list = await all({})
    const pid = list.find((a) => !a.end_timestamp)!.project_id!
    const want = list.filter((a) => a.project_id === pid && !a.end_timestamp)
    const r = await mockDeviceAlarms({ page_options: { page: 1, limit: 1 }, project_id: pid, only_ongoing: true, start_time: 1, end_time: Date.now() + 1000 }, admin)
    expect(r.total).toBe(String(want.length))
    expect(r.device_alarm_entities).toHaveLength(1)
  })
  it('only_integrated：认这个参数；演示项目都属于集成项目，结果和不带一样', async () => {
    for (const user of [admin, dealer]) expect(await all({ only_integrated: true }, user)).toEqual(await all({}, user))
  })
  it('经销商账号：筛别家项目的 id 什么也拿不到', async () => {
    const mine = new Set((await all({}, dealer)).map((a) => a.project_id))
    const other = (await all({})).find((a) => !mine.has(a.project_id))!
    expect(await all({ project_id: other.project_id }, dealer)).toEqual([])
  })
})
