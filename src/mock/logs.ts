// 演示数据：操作日志（只在演示数据模式用，交付包不含）。形状与真实接口 /ctrl/operate-logs 一致：
// 时间是秒级字符串、total 是字符串、值为 0 的字段省略（有的操作没有 result、控制屏上操作的没有 user_name）。
import type { RawOperateContent, RawOperateLog, RawOperateLogs } from '@/features/operateLogs/model'

const BASE = Date.parse('2026-01-15T09:40:00+08:00') / 1000
const ok = (content: string): RawOperateContent => ({ device_id: '1514027092', device_name: '控制屏', content, result: 1 })
const fail = (content: string, fail_reason?: string): RawOperateContent => ({ device_id: '1514027092', device_name: '控制屏', content, result: 2, ...(fail_reason ? { fail_reason } : {}) })
const none = (content: string): RawOperateContent => ({ device_id: '1514027092', device_name: '控制屏', content })

const HEAD: Omit<RawOperateLog, 'id' | 'operate_time'>[] = [
  { project_id: 'PRJ-10241', log_type: 1000, user_name: '张建国', content: [ok('系统开关：开'), ok('运行模式：制热'), fail('客厅温度：22', '设备离线')] },
  { project_id: 'PRJ-10242', log_type: 3, content: [ok('打开新风除湿机'), none('设置新风除湿机露点温度为：12.0'), ok('设置新风除湿机风速为：低')] },
  { project_id: 'PRJ-10245', log_type: 4, user_name: '李工', content: [ok('设置主卧温控面板温度为：24.5，并将运行模式切换为制冷；同时关闭次卧、书房、儿童房、保姆间四个房间的温控面板（本条为较长的操作内容，用来检查换行后右侧结果仍与第一行对齐）')] },
  { project_id: 'PRJ-NOT-EXIST', log_type: 1000, user_name: '张建国', content: [fail('系统开关：关')] },
  { project_id: 'PRJ-10243', log_type: 1000, user_name: '张建国', content: [
    ok('系统开关：开'), ok('运行模式：制冷'), ok('客厅开关：开'), ok('客厅温度：25'), ok('主卧开关：开'), ok('主卧温度：25'),
    ok('次卧开关：开'), ok('次卧温度：26'), ok('书房开关：开'), fail('书房温度：26', '控制屏未应答'), ok('新风机开关：开'),
  ] },
  { project_id: 'PRJ-10246', log_type: 3, content: [] },
  { project_id: 'PRJ-10247', log_type: 1000, user_name: '李工', content: [ok('定时任务：\n  工作日 08:00 开\n  工作日 18:00 关')] },
]
const TAIL_TEXT = ['系统开关：开', '系统开关：关', '运行模式：制冷', '运行模式：除湿', '新风机开关：开', '客厅温度：24']
const TAIL_PROJECT = ['PRJ-10241', 'PRJ-10242', 'PRJ-10243', 'PRJ-10245', 'PRJ-10246', 'PRJ-10247', 'PRJ-10248']

const ALL: RawOperateLog[] = Array.from({ length: 47 }, (_, i) => {
  const head = HEAD[i]
  const body = head ?? {
    project_id: TAIL_PROJECT[i % TAIL_PROJECT.length], log_type: i % 3 === 0 ? 3 : 1000,
    ...(i % 4 === 0 ? {} : { user_name: i % 2 ? '张建国' : '李工' }),
    content: [ok(TAIL_TEXT[i % TAIL_TEXT.length]), ...(i % 5 === 0 ? [ok(TAIL_TEXT[(i + 2) % TAIL_TEXT.length])] : [])],
  }
  return { id: `LOG-${String(1000 - i)}`, operate_time: String(BASE - i * 1987), ...body }
})

/** 按后端的分页方式返回一页（时间从新到旧）；projectId 和真实接口的 project_id 一样精确匹配，没有记录时两个字段都省略 */
export function mockOperateLogs(page: number, limit: number, projectId: string | null = null): RawOperateLogs {
  const list = projectId === null ? ALL : ALL.filter((l) => l.project_id === projectId)
  const start = (Math.max(1, page) - 1) * limit
  const entities = structuredClone(list.slice(start, start + limit))
  return { ...(entities.length ? { entities } : {}), ...(list.length ? { total: String(list.length) } : {}) }
}
