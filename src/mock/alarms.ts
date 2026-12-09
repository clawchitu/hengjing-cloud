// 报警接口的演示回包（内容都是编的，交付包里由 __HJC_MOCK__ 剔除）。字段形状同真实接口：毫秒字符串、没结束的没有 end_timestamp。
// 时间按打开页面的时刻往前推，演示站什么时候打开都有近期记录。
import { ApiError } from '../api/errors'
import type { RawAlarm, RawAlarms } from '../features/alarms/model'
import { dealerOf, projects, type User } from './org'

// only_integrated：演示报警全都算集成项目的（PRJ-DEMO-GONE 是集成项目里的、但项目列表里对不上的项目，给「未知项目」那一行用），没有可过滤的，收下照常返回。
interface Req { page_options: { page: number; limit: number }; only_integrated?: true; project_id?: string; only_ongoing?: true; start_time?: number; end_time?: number }

const MIN = 60_000
const KINDS: Omit<RawAlarm, 'id' | 'project_id'>[] = [
  { device_info: '客厅温控面板', content: '面板通讯中断' },
  { device_info: '新风除湿机', content: '初效滤网需要更换' },
  { device_info: '主卧空气传感器', content: '二氧化碳传感器读数异常，已连续 30 分钟没有变化，请检查传感器接线和供电' },
  { device_info: '一层集分水器与地暖循环水泵控制模块', content: '循环水泵过载保护' },
  { device_info: '网关' },
]
// [项目, 内容序号, 多少分钟前开始, 持续多少分钟（0 = 没结束）]
const SEED: [string, number, number, number][] = [
  ['PRJ-10241', 0, 69, 0], ['PRJ-10244', 4, 135, 0], ['PRJ-50103', 1, 180, 45], ['PRJ-DEMO-GONE', 1, 260, 30],
  ['PRJ-10241', 2, 1570, 0], ['PRJ-10241', 3, 1800, 95], ['PRJ-60013', 3, 2100, 0], ['PRJ-20117', 4, 2300, 12],
  ...Array.from({ length: 24 }, (_, i): [string, number, number, number] => [['PRJ-10242', 'PRJ-30058', 'PRJ-40011'][i % 3], i % 5, 2600 + i * 240, 20 + i * 7]),
  ['PRJ-10241', 1, 15_000, 600], ['PRJ-30058', 0, 30_000, 240], ['PRJ-10241', 3, 60_000, 0],
]
const base = Date.now()
const ALARMS: RawAlarm[] = SEED.map(([project_id, kind, ago, lasted], i) => {
  const at = base - ago * MIN
  return { id: `demo-alarm-${i + 1}`, project_id, ...KINDS[kind], timestamp: String(at), ...(lasted ? { end_timestamp: String(at + lasted * MIN) } : {}) }
})

/**
 * 只给 e2e 用：页面加载前设置 window.__HJC_MOCK_ALARMS__（e2e/fixtures.ts 默认 empty）。empty 没有报警；error 读取失败
 */
type Scene = 'empty' | 'error'

export async function mockDeviceAlarms(q: Req, user: User): Promise<RawAlarms> {
  const scene = (globalThis as { __HJC_MOCK_ALARMS__?: Scene }).__HJC_MOCK_ALARMS__
  if (scene === 'error') throw new ApiError('bad_request', '演示：读取失败')
  if (scene === 'empty') return {}
  const dealerIdOf = (id?: string) => { const p = projects.find((x) => x.id === id); return p && dealerOf(p.groupId) }
  const list = ALARMS.filter((a) =>
    (user.role === 'admin' || dealerIdOf(a.project_id) === user.dealerId)
    && (!q.project_id || a.project_id === q.project_id)
    && (!q.only_ongoing || !('end_timestamp' in a))
    // 和测试服一样：按开始时间筛，含两头；两个都给了才生效
    && (!q.start_time || !q.end_time || (Number(a.timestamp) >= q.start_time && Number(a.timestamp) <= q.end_time)))
  const { page, limit } = q.page_options
  return { device_alarm_entities: list.slice((page - 1) * limit, page * limit), total: String(list.length) }
}
