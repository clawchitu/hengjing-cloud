// S10c 新风运行设置的编辑规则与 204 组装（纯函数）。
import { describe, expect, it } from 'vitest'
import { decodeReply, encodeMessage, explicitFieldsOf } from '@/api/ctrl'
import * as pb from '@/api/gen/ctrl200_pb.js'
import { BLOCK_204_CONTROL_TYPE, BLOCK_204_NO_READING, BLOCK_204_NOT_SETTABLE } from '@/api/writeLockVerify'
import {
  build204, canStepSetpoint, describeChanges, deviceOff, draftChanges, editBlock, editDraft, newDraft, panelBlock, reconcileDraft, sameRaw210, sameSettings, stepSetpoint, switchMismatch,
  TEXT_CONFLICT, TEXT_CT_LOCKED, TEXT_DEVICE_OFF, TEXT_DEW_INACTIVE, TEXT_DISCONNECTED, TEXT_HUM_INACTIVE, TEXT_NO_CHANGES, TEXT_OFFLINE, TEXT_STALE, TEXT_WRITE_OFF,
  type FaCtx,
} from '../edit'
import { toSettingsView, type Raw210 } from '../model'
import { ID_260911001, R210_260911001 } from './fixtures'
import { flat210 } from '@/api/__tests__/setDataFixtures'
import { LIVE_210_260911001 } from '@/api/__tests__/live1208'

const ID = 1514027092
const CTX: FaCtx = { online: true, fresh: true, connected: true, writable: null }
const raw = (o: object = {}): Raw210 => flat210({ id: ID, name: 'TXFS500', controlType: 0, dewPoint: 13, humiditySet: 55, windSpeed: 2, switch: 1, canChange: true, ...o })
const view = (o: object = {}) => toSettingsView(raw(o), ID)
/** 12/8 实测 260911001 的 210：露点控制，露点 13（13–18），湿度 55（45–60），can_change；回包里没有 wind_speed、switch */
const LIVE = decodeReply(pb.RunningCtrlGetReplySchema, LIVE_210_260911001.trim()) as Raw210
/** 所有字段 -1，只有 over 里的字段是真实值 */
const minus1 = (over: object) => ({ id: ID, name: 'TXFS500', controlType: -1, dewPoint: -1, humiditySet: -1, windSpeed: -1, switch: -1, ...over })

describe('panelBlock / editBlock', () => {
  it('面板整体只读：功能开关 / 权限、项目离线、读取失败、设备未连接', () => {
    expect(panelBlock({ ...CTX, writable: TEXT_WRITE_OFF })).toBe(TEXT_WRITE_OFF)
    expect(panelBlock({ ...CTX, online: false })).toBe(TEXT_OFFLINE)
    expect(panelBlock({ ...CTX, fresh: false })).toBe(TEXT_STALE)
    expect(panelBlock({ ...CTX, connected: false })).toBe(TEXT_DISCONNECTED)
    expect(panelBlock(CTX)).toBeNull()
  })

  it('control_type = -1：只禁用控制类型、露点、湿度；风速、开关照常可设', () => {
    const s = view({ controlType: -1, dewPoint: -1, humiditySet: -1 })
    expect(editBlock(s, null, 'controlType', CTX)).toBe(BLOCK_204_NOT_SETTABLE)
    expect(editBlock(s, null, 'dewPoint', CTX)).toBe(BLOCK_204_CONTROL_TYPE)
    expect(editBlock(s, null, 'humiditySet', CTX)).toBe(BLOCK_204_CONTROL_TYPE)
    expect(editBlock(s, null, 'windSpeed', CTX)).toBeNull()
    expect(editBlock(s, null, 'switch', CTX)).toBeNull()
  })

  it('某项读到 -1：只禁用那一项', () => {
    const s = view({ humiditySet: -1 })
    expect(editBlock(s, null, 'humiditySet', CTX)).toBe(BLOCK_204_NOT_SETTABLE)
    for (const f of ['controlType', 'windSpeed', 'switch'] as const) expect(editBlock(s, null, f, CTX)).toBeNull()
  })

  it('露点 / 湿度二选一（按草稿优先的控制类型）；can_change = false 时控制类型不可切换', () => {
    const s = view()
    expect(editBlock(s, null, 'dewPoint', CTX)).toBe(TEXT_DEW_INACTIVE)
    expect(editBlock(s, null, 'humiditySet', CTX)).toBeNull()
    const d = editDraft(s, null, 'controlType', 1, CTX)
    expect(editBlock(s, d, 'dewPoint', CTX)).toBeNull()
    expect(editBlock(s, d, 'humiditySet', CTX)).toBe(TEXT_HUM_INACTIVE)
    expect(editBlock(view({ canChange: false }), null, 'controlType', CTX)).toBe(TEXT_CT_LOCKED)
  })

  it('设备关着：只能改开关；草稿里开机后其他项可改；开关读数不可设置时不按关处理', () => {
    const s = view({ switch: 0 })
    expect(editBlock(s, null, 'windSpeed', CTX)).toBe(TEXT_DEVICE_OFF)
    expect(editBlock(s, null, 'switch', CTX)).toBeNull()
    const on = editDraft(s, null, 'switch', 1, CTX)
    expect(editBlock(s, on, 'windSpeed', CTX)).toBeNull()
    expect(editBlock(view({ switch: -1 }), null, 'windSpeed', CTX)).toBeNull()
  })

  it('202 说设备开着、210 开关读到关（读数不一致）：按 202 处理，不拦其他项；202 说关或不知道时照旧拦', () => {
    const s = view({ switch: 0 })
    const on = { ...CTX, unitOn: true }
    expect(switchMismatch(s, on)).toBe(true)
    expect(deviceOff(s, null, on)).toBe(false)
    for (const f of ['controlType', 'humiditySet', 'windSpeed', 'switch'] as const) expect(editBlock(s, null, f, on), f).toBeNull()
    for (const unitOn of [false, null, undefined]) {
      expect(switchMismatch(s, { unitOn })).toBe(false)
      expect(editBlock(s, null, 'windSpeed', { ...CTX, unitOn })).toBe(TEXT_DEVICE_OFF)
    }
    // 两边都是开、或 210 的开关读不出来：不算不一致
    expect(switchMismatch(view(), on)).toBe(false)
    expect(switchMismatch(view({ switch: -1 }), on)).toBe(false)
  })

  it('读数不一致时用户在草稿里明确选了关：按关处理，其他改动去掉', () => {
    const s = view({ switch: 0 })
    const on = { ...CTX, unitOn: true }
    let d = editDraft(s, null, 'windSpeed', 1, on)
    expect(d.values).toEqual({ windSpeed: 1 })
    // 开关读数已经是 0，点「关」等于没改：不进草稿，其他改动保留
    d = editDraft(s, d, 'switch', 0, on)
    expect(deviceOff(s, d, on)).toBe(false)
    expect(build204(s, raw({ switch: 0 }), d, on)).toMatchObject({ ok: true, changed: ['windSpeed'] })
  })

  it('12/8 实测 260911001（210 没带 switch = 关，202 是开）：能改露点，204 只带露点和控制类型', () => {
    const s = toSettingsView(LIVE, ID_260911001)
    const on = { ...CTX, unitOn: true }
    expect(switchMismatch(s, on)).toBe(true)
    expect(editBlock(s, null, 'dewPoint', CTX)).toBe(TEXT_DEVICE_OFF)
    const d = editDraft(s, null, 'dewPoint', 13.5, on)
    const r = build204(s, LIVE, d, on)
    expect(r).toMatchObject({ ok: true, changed: ['dewPoint'] })
    expect(r.ok && r.query).toEqual({ id: ID_260911001, name: 'TXFS500', controlType: 1, dewPoint: 13.5, humiditySet: -1, windSpeed: -1, switch: -1 })
    // 没有 202 的开关状态时（预检读不到）不放行
    expect(build204(s, LIVE, d, CTX)).toMatchObject({ ok: false })
  })
})

describe('editDraft / draftChanges / reconcileDraft', () => {
  it('改回读数值等于没改；切换控制类型去掉不再生效的设定值；关机去掉其他改动', () => {
    const s = view()
    let d = editDraft(s, null, 'windSpeed', 1, CTX)
    expect(draftChanges(s, d)).toEqual([['windSpeed', 2, 1]])
    d = editDraft(s, d, 'windSpeed', 2, CTX)
    expect(draftChanges(s, d)).toEqual([])
    d = editDraft(s, d, 'humiditySet', 56, CTX)
    d = editDraft(s, d, 'controlType', 1, CTX)
    expect(d.values).toEqual({ controlType: 1 })
    d = editDraft(s, d, 'windSpeed', 0, CTX)
    d = editDraft(s, d, 'switch', 0, CTX)
    expect(d.values).toEqual({ switch: 0 })
  })

  it('不能改的项不进草稿', () => {
    const s = view({ controlType: -1, dewPoint: -1, humiditySet: -1 })
    expect(editDraft(s, null, 'controlType', 1, CTX).values).toEqual({})
    expect(editDraft(s, null, 'humiditySet', 50, CTX).values).toEqual({})
  })

  it('回读后：已等于草稿 → 清除（applied）；外部改了基准 → 冲突；改动项变得不能设置 → 清除（blocked）；换了设备 → gone', () => {
    const s = view()
    const d = editDraft(s, null, 'windSpeed', 1, CTX)
    expect(reconcileDraft(d, view({ windSpeed: 1 }), CTX)).toMatchObject({ draft: null, cleared: 'applied' })
    expect(reconcileDraft(d, view({ windSpeed: 0 }), CTX).conflict).toEqual(['windSpeed'])
    expect(reconcileDraft(d, view({ windSpeed: -1 }), CTX)).toMatchObject({ draft: null, cleared: 'blocked' })
    expect(reconcileDraft(d, view(), { ...CTX, connected: false })).toMatchObject({ draft: null, cleared: 'blocked' })
    expect(reconcileDraft(d, toSettingsView({ ...raw(), id: 7 }, 7), CTX)).toMatchObject({ draft: null, cleared: 'gone' })
    expect(reconcileDraft(d, s, CTX).draft).toBe(d)
  })

  it('最近一次读取失败（fresh = false，暂时没有新鲜读数）：草稿保留、不能下发；真正不能设置的照旧清除；恢复后可下发', () => {
    const s = view()
    const d = editDraft(s, null, 'windSpeed', 1, CTX)
    const stale = { ...CTX, fresh: false }
    expect(reconcileDraft(d, s, stale)).toEqual({ draft: d, conflict: [] })
    expect(build204(s, raw(), d, stale)).toEqual({ ok: false, reason: TEXT_STALE })
    expect(reconcileDraft(d, s, { ...stale, online: false })).toMatchObject({ draft: null, cleared: 'blocked' })
    expect(reconcileDraft(d, s, { ...stale, connected: false })).toMatchObject({ draft: null, cleared: 'blocked' })
    expect(reconcileDraft(d, view({ windSpeed: -1 }), stale)).toMatchObject({ draft: null, cleared: 'blocked' })
    expect(reconcileDraft(d, s, CTX).draft).toBe(d)
    expect(build204(s, raw(), d, CTX).ok).toBe(true)
  })

  it('设定值步进：露点 0.5、湿度 1；控制屏没给范围时按默认（露点 13–18、湿度 40–60）；不在格点上先对齐', () => {
    const s = view()
    expect(s.limits).toEqual({ dewPoint: { min: 13, max: 18, step: 0.5, reported: false }, humiditySet: { min: 40, max: 60, step: 1, reported: false } })
    expect(stepSetpoint(s, 'dewPoint', 13, 1)).toBe(13.5)
    expect(stepSetpoint(s, 'dewPoint', 13.2, -1)).toBe(13)
    expect(stepSetpoint(s, 'dewPoint', 18, 1)).toBe(18)
    expect(stepSetpoint(s, 'dewPoint', 13, -1)).toBe(13)
    expect(stepSetpoint(s, 'humiditySet', 55, 1)).toBe(56)
    expect(stepSetpoint(s, 'humiditySet', 40, -1)).toBe(40)
    expect(stepSetpoint(s, 'humiditySet', 60, 1)).toBe(60)
    expect(canStepSetpoint(s, 'dewPoint', 18, 1)).toBe(false)
    expect(canStepSetpoint(s, 'dewPoint', 18, -1)).toBe(true)
    expect(canStepSetpoint(s, 'humiditySet', 40, -1)).toBe(false)
  })

  it('设定值步进用控制屏给的范围（12/8 实测 260911001：露点 13–18、湿度 45–60）；读数在范围外时一步回到范围内', () => {
    const s = toSettingsView(LIVE, ID_260911001)
    expect(s.limits).toEqual({ dewPoint: { min: 13, max: 18, step: 0.5, reported: true }, humiditySet: { min: 45, max: 60, step: 1, reported: true } })
    expect(stepSetpoint(s, 'humiditySet', 45, -1)).toBe(45)
    expect(canStepSetpoint(s, 'humiditySet', 45, -1)).toBe(false)
    expect(stepSetpoint(s, 'humiditySet', 60, 1)).toBe(60)
    const narrow = toSettingsView({ ...raw(), dewPoint: { value: 12, min: 14, max: 16 } } as Raw210, ID)
    expect(stepSetpoint(narrow, 'dewPoint', 12, 1)).toBe(14)
    expect(stepSetpoint(narrow, 'dewPoint', 12, -1)).toBe(14)
    expect(stepSetpoint(narrow, 'dewPoint', 17, 1)).toBe(16)
  })
})

describe('build204（唯一的组装点）', () => {
  const enc = (q: object) => decodeReply(pb.RunningCtrlSetQuerySchema, encodeMessage(pb.RunningCtrlSetQuerySchema, q))

  it('只放改了的字段，其余 -1；id、name 取读数；登记的明确字段只有 id、name 和改动', () => {
    const s = view()
    const r = build204(s, raw(), editDraft(s, null, 'windSpeed', 1, CTX), CTX)
    expect(r).toMatchObject({ ok: true, changed: ['windSpeed'] })
    if (!r.ok) return
    expect(r.query).toEqual(minus1({ windSpeed: 1 }))
    expect([...explicitFieldsOf(r.query)].sort()).toEqual(['id', 'name', 'windSpeed'])
    expect(enc(r.query)).toEqual(minus1({ windSpeed: 1 }))
  })

  it('明确的 0 能发：风速低、关机、湿度控制', () => {
    for (const [f, base, v] of [['windSpeed', { windSpeed: 1 }, 0], ['switch', {}, 0], ['controlType', { controlType: 1 }, 0]] as const) {
      const s = view(base)
      const r = build204(s, raw(base), editDraft(s, null, f, v, CTX), CTX)
      expect(r.ok && r.query).toEqual(minus1({ [f]: 0 }))
      expect(r.ok && explicitFieldsOf(r.query).has(f)).toBe(true)
    }
  })

  it('11/25 实测读数（humidity_set = -1）：只改风速能发，湿度仍 -1', () => {
    const r0 = decodeReply(pb.RunningCtrlGetReplySchema, R210_260911001) as Raw210
    const s = toSettingsView(r0, ID_260911001)
    // 实测 switch 缺省 0（关）：先开机
    const d = editDraft(s, editDraft(s, null, 'switch', 1, CTX), 'windSpeed', 1, CTX)
    const r = build204(s, r0, d, CTX)
    expect(r.ok && r.query).toEqual({ id: ID_260911001, name: 'TXFS500', controlType: -1, dewPoint: -1, humiditySet: -1, windSpeed: 1, switch: 1 })
  })

  it('不给 Query：只读、没有改动、冲突、读数为空或 id 不符（blocked204 兜底）', () => {
    const s = view()
    const d = editDraft(s, null, 'windSpeed', 1, CTX)
    expect(build204(s, raw(), d, { ...CTX, writable: TEXT_WRITE_OFF })).toEqual({ ok: false, reason: TEXT_WRITE_OFF })
    expect(build204(s, raw(), null, CTX)).toEqual({ ok: false, reason: TEXT_NO_CHANGES })
    expect(build204(view({ windSpeed: 0 }), raw({ windSpeed: 0 }), d, CTX)).toEqual({ ok: false, reason: TEXT_CONFLICT })
    expect(build204(s, null, d, CTX)).toEqual({ ok: false, reason: BLOCK_204_NO_READING })
    expect(build204(s, raw({ id: 7 }), d, CTX)).toEqual({ ok: false, reason: BLOCK_204_NO_READING })
  })

  it('设定值不在范围 / 步长上不给 Query；范围按这台设备的（控制屏给的优先，没给按默认）', () => {
    const s = view()
    const d = { ...newDraft(s), values: { humiditySet: 80 } }
    expect(build204(s, raw(), d, CTX)).toEqual({ ok: false, reason: '湿度设定不在可设范围内（40–60 %RH）' })
    expect(build204(s, raw(), { ...d, values: { humiditySet: 55.5 } }, CTX)).toMatchObject({ ok: false })
    for (const v of [39, 61]) expect(build204(s, raw(), { ...d, values: { humiditySet: v } }, CTX), String(v)).toMatchObject({ ok: false })
    for (const v of [40, 60]) expect(build204(s, raw(), { ...d, values: { humiditySet: v } }, CTX), String(v)).toMatchObject({ ok: true })
    // 控制屏给了 45–60：默认范围里的 42 也不能发
    const lr = { ...raw(), humiditySet: { value: 55, min: 45, max: 60 } } as Raw210
    const ls = toSettingsView(lr, ID)
    expect(build204(ls, lr, { ...newDraft(ls), values: { humiditySet: 42 } }, CTX)).toEqual({ ok: false, reason: '湿度设定不在可设范围内（45–60 %RH）' })
    expect(build204(ls, lr, { ...newDraft(ls), values: { humiditySet: 45 } }, CTX)).toMatchObject({ ok: true })
    const dr = raw({ controlType: 1 }), ds = toSettingsView(dr, ID)
    expect(build204(ds, dr, { ...newDraft(ds), values: { dewPoint: 12.5 } }, CTX)).toEqual({ ok: false, reason: '露点设定不在可设范围内（13.0–18.0 °C）' })
    expect(build204(ds, dr, { ...newDraft(ds), values: { dewPoint: 18 } }, CTX)).toMatchObject({ ok: true })
  })

  it('控制了露点或湿度，控制类型必传（12/8 后端口径）：没改控制类型时带当前读数，湿度控制的 0 也明确发出', () => {
    const s = view()
    const r = build204(s, raw(), editDraft(s, null, 'humiditySet', 56, CTX), CTX)
    expect(r).toMatchObject({ ok: true, changed: ['humiditySet'] })
    expect(r.ok && r.query).toEqual(minus1({ controlType: 0, humiditySet: 56 }))
    expect(r.ok && [...explicitFieldsOf(r.query)].sort()).toEqual(['controlType', 'humiditySet', 'id', 'name'])
    expect(r.ok && enc(r.query)).toEqual(minus1({ controlType: 0, humiditySet: 56 }))
    const dr = raw({ controlType: 1 }), ds = toSettingsView(dr, ID)
    const r2 = build204(ds, dr, editDraft(ds, null, 'dewPoint', 14, CTX), CTX)
    expect(r2.ok && r2.query).toEqual(minus1({ controlType: 1, dewPoint: 14 }))
    // 同一次里切了控制类型再改设定值：控制类型用草稿的，changed 两项都有
    let d = editDraft(s, null, 'controlType', 1, CTX)
    d = editDraft(s, d, 'dewPoint', 14, CTX)
    const r3 = build204(s, raw(), d, CTX)
    expect(r3).toMatchObject({ ok: true, changed: ['controlType', 'dewPoint'] })
    expect(r3.ok && r3.query).toEqual(minus1({ controlType: 1, dewPoint: 14 }))
    // 只改风速、开关：控制类型仍是 -1
    const r4 = build204(s, raw(), editDraft(s, null, 'windSpeed', 1, CTX), CTX)
    expect(r4.ok && r4.query).toEqual(minus1({ windSpeed: 1 }))
  })

  it('控制类型读数无效（枚举外）时不能下发露点、湿度（界面已禁用，这里是兜底）', () => {
    const br = raw({ controlType: 5 }), bs = toSettingsView(br, ID)
    const r = build204(bs, br, { ...newDraft(bs), values: { humiditySet: 56 } }, CTX)
    expect(r.ok).toBe(false)
  })

  it('sameRaw210：全部原始字段严格比较（不折叠、不取整，无效值按原值，缺省按 proto3 默认值）', () => {
    expect(sameRaw210(raw(), raw())).toBe(true)
    expect(sameRaw210({ id: ID }, { id: ID, name: '', controlType: 0, canChange: false })).toBe(true)
    for (const o of [{ dewPoint: 14 }, { dewPoint: 13.004 }, { name: 'X' }, { canChange: false }, { switch: 0 }, { id: 7 }]) expect(sameRaw210(raw(), raw(o))).toBe(false)
    expect(sameRaw210(raw({ controlType: -1, dewPoint: 13 }), raw({ controlType: -1, dewPoint: 14 }))).toBe(false)
    expect(sameRaw210(raw({ humiditySet: 65536 }), raw({ humiditySet: -100 }))).toBe(false)
    expect(sameRaw210(raw(), null)).toBe(false)
  })

  it('sameRaw210 比 SetData 的内容：同一份回包解码两次相同；value / min / max 任一不同、一边缺失一边是 0 都算变化', () => {
    const decode = () => decodeReply(pb.RunningCtrlGetReplySchema, R210_260911001) as Raw210
    expect(decode().dewPoint).not.toBe(decode().dewPoint)
    expect(sameRaw210(decode(), decode())).toBe(true)
    for (const f of ['dewPoint', 'humiditySet'] as const) {
      const at = (d: Raw210['dewPoint']) => ({ ...raw(), [f]: d })
      const base = { value: 12, min: 8, max: 16 }
      expect(sameRaw210(at(base), at({ ...base }))).toBe(true)
      for (const o of [{ value: 12.5 }, { min: 9 }, { max: 15 }]) expect(sameRaw210(at(base), at({ ...base, ...o }))).toBe(false)
      expect(sameRaw210(at(undefined), at(undefined))).toBe(true)
      expect(sameRaw210(at(undefined), at({ value: 0, min: 0, max: 0 }))).toBe(false)
      expect(sameRaw210(at({ value: 0, min: 0, max: 0 }), at(undefined))).toBe(false)
    }
  })

  it('露点的 SetData 整个缺失：不能改露点、不给 Query；缺失的是没改的项时，改风速照常', () => {
    const r = raw({ controlType: 1, dewPoint: undefined })
    const s = toSettingsView(r, ID)
    expect(s.fields.dewPoint).toEqual({ state: 'invalid', value: null })
    expect(toSettingsView(raw({ controlType: 1, dewPoint: 0 }), ID).fields.dewPoint).toEqual({ state: 'settable', value: 0 })
    expect(build204(s, r, { ...newDraft(s), values: { dewPoint: 13 } }, CTX).ok).toBe(false)
    expect(build204(s, r, editDraft(s, null, 'windSpeed', 1, CTX), CTX)).toMatchObject({ ok: true, changed: ['windSpeed'] })
  })

  it('sameSettings 比对整份读数；describeChanges 文案', () => {
    expect(sameSettings(view(), view())).toBe(true)
    expect(sameSettings(view(), view({ dewPoint: 14 }))).toBe(false)
    expect(sameSettings(view(), view({ canChange: false }))).toBe(false)
    const s = view()
    expect(describeChanges(draftChanges(s, editDraft(s, null, 'windSpeed', 1, CTX)))).toBe('风速 自动 → 高')
    expect(describeChanges([['dewPoint', 13, 13.5], ['humiditySet', 55, 56], ['switch', 1, 0], ['controlType', 0, 1]])).toBe('露点设定 13.0 °C → 13.5 °C，湿度设定 55 %RH → 56 %RH，开关 开 → 关，控制类型 湿度控制 → 露点控制')
  })
})
