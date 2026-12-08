import { describe, expect, it } from 'vitest'
import { BLOCK_204_CONTROL_TYPE, BLOCK_204_NO_READING, BLOCK_204_NOT_SETTABLE, blocked204 as blocked, matchRunningCtrl as match, settable204 as settable, VERIFIABLE_FIELDS } from '../writeLockVerify'
import { checkSentRecord, parseStored } from '../writeLock'
import { flat210 } from './setDataFixtures'

const ID = 1514027092
// 用例里的 210 读数写成扁平数值，这里统一换成 SetData（没写的保持缺失）
const matchRunningCtrl = (r: Parameters<typeof match>[0], reply: object | null, o: { connected: boolean }) => match(r, reply && flat210(reply), o)
const settable204 = (r: object) => settable(flat210(r))
const blocked204 = (r: object | null, id: number | null, changed: string[]) => blocked(r && flat210(r), id, changed)
const NONE = { controlType: -1, dewPoint: -1, humiditySet: -1, windSpeed: -1, switch: -1 }
const ON = { connected: true }
const rec = (t: Partial<typeof NONE>) => ({ msg: 204, deviceId: ID, target: { ...NONE, ...t } })
// 11/25 实测 260911001 的 210：control_type、switch、can_change 缺省（= 0），humidity_set = -1
const live = { id: ID, name: 'TXFS500', controlType: 0, dewPoint: 13, humiditySet: -1, windSpeed: 2, switch: 0, canChange: false }

describe('matchRunningCtrl（204 → 210）', () => {
  it('可核对字段清单', () => {
    expect(VERIFIABLE_FIELDS[204]).toEqual(['controlType', 'dewPoint', 'humiditySet', 'windSpeed', 'switch'])
  })
  it('四态各一例', () => {
    expect(matchRunningCtrl(rec({ windSpeed: 2 }), live, ON)).toEqual({ verdict: 'applied', fields: { windSpeed: 'applied' } })
    expect(matchRunningCtrl(rec({ windSpeed: 1 }), live, ON)).toEqual({ verdict: 'unchanged', fields: { windSpeed: 'unchanged' } })
    expect(matchRunningCtrl(rec({ humiditySet: 50 }), live, ON)).toEqual({ verdict: 'unverifiable', fields: { humiditySet: 'unverifiable' } })
    expect(matchRunningCtrl(rec({ windSpeed: 2 }), live, { connected: false })).toEqual({ verdict: 'unknown', fields: { windSpeed: 'unknown' } })
  })
  it('control_type / switch / wind_speed 缺省 0 是真实读数：判一致和不一致', () => {
    const omitted = { id: ID, dewPoint: 13 } // 三个字段都没出现在线上
    expect(matchRunningCtrl(rec({ controlType: 0 }), omitted, ON)).toMatchObject({ verdict: 'applied' })
    expect(matchRunningCtrl(rec({ controlType: 1 }), omitted, ON)).toMatchObject({ verdict: 'unchanged' })
    expect(matchRunningCtrl(rec({ switch: 0 }), omitted, ON)).toMatchObject({ verdict: 'applied' })
    expect(matchRunningCtrl(rec({ switch: 1 }), omitted, ON)).toMatchObject({ verdict: 'unchanged' })
    expect(matchRunningCtrl(rec({ windSpeed: 0 }), omitted, ON)).toMatchObject({ verdict: 'applied' })
    expect(matchRunningCtrl(rec({ windSpeed: 2 }), omitted, ON)).toMatchObject({ verdict: 'unchanged' })
  })
  it('设定值：浮点按 0.05；读数 -1、65536 无法核对；control_type = -1 时设定值无法核对', () => {
    expect(matchRunningCtrl(rec({ dewPoint: 13.02 }), live, ON)).toMatchObject({ verdict: 'applied' })
    expect(matchRunningCtrl(rec({ dewPoint: 13.5 }), live, ON)).toMatchObject({ verdict: 'unchanged' })
    expect(matchRunningCtrl(rec({ dewPoint: 13 }), { ...live, dewPoint: 65536 }, ON)).toMatchObject({ verdict: 'unverifiable' })
    expect(matchRunningCtrl(rec({ dewPoint: 13 }), { ...live, controlType: -1 }, ON)).toMatchObject({ verdict: 'unverifiable' })
  })
  it('SetData 整个缺失 → 无法核对（不能当 0 判未变化或已生效）；SetData 在、value 为 0 → 真实的 0，照常比对', () => {
    const { dewPoint: _d, ...missing } = live
    expect(matchRunningCtrl(rec({ dewPoint: 13 }), missing, ON)).toEqual({ verdict: 'unverifiable', fields: { dewPoint: 'unverifiable' } })
    expect(matchRunningCtrl(rec({ dewPoint: 0 }), missing, ON)).toMatchObject({ verdict: 'unverifiable' })
    expect(matchRunningCtrl(rec({ dewPoint: 13 }), { ...live, dewPoint: 0 }, ON)).toMatchObject({ verdict: 'unchanged' })
    expect(matchRunningCtrl(rec({ dewPoint: 0 }), { ...live, dewPoint: 0 }, ON)).toMatchObject({ verdict: 'applied' })
  })
  it('浮点 0.05 边界：差 0.04 判一致，差 0.05 判未变化', () => {
    expect(matchRunningCtrl(rec({ dewPoint: 13.04 }), live, ON)).toMatchObject({ verdict: 'applied' })
    expect(matchRunningCtrl(rec({ dewPoint: 13.05 }), live, ON)).toMatchObject({ verdict: 'unchanged' })
    expect(matchRunningCtrl(rec({ dewPoint: 12.95 }), live, ON)).toMatchObject({ verdict: 'unchanged' })
  })
  it('浮点边界不受二进制误差影响：正好差 0.05 一律判未变化；经 32 位 float 编解码后的读数判一致', () => {
    for (const [got, want] of [[2, 2.05], [2.05, 2], [0.1, 0.15], [35, 35.05], [69.95, 70], [13.5, 13.55]]) {
      expect(matchRunningCtrl(rec({ humiditySet: want }), { ...live, controlType: 0, humiditySet: got }, ON)).toMatchObject({ verdict: 'unchanged' })
      expect(matchRunningCtrl(rec({ humiditySet: want }), { ...live, controlType: 0, humiditySet: Math.fround(got) }, ON)).toMatchObject({ verdict: 'unchanged' })
    }
    for (const v of [13.05, 12.5, 21.3, 8.1, 15.9, 0.1, 65.7]) {
      expect(matchRunningCtrl(rec({ dewPoint: v }), { ...live, dewPoint: Math.fround(v) }, ON)).toMatchObject({ verdict: 'applied' })
      expect(matchRunningCtrl(rec({ dewPoint: v }), { ...live, dewPoint: Math.fround(v + 0.04) }, ON)).toMatchObject({ verdict: 'applied' })
      expect(matchRunningCtrl(rec({ dewPoint: v }), { ...live, dewPoint: Math.fround(v + 0.06) }, ON)).toMatchObject({ verdict: 'unchanged' })
    }
  })
  it('枚举读数 -1 / 65536 → 无法核对（不判未变化）', () => {
    for (const bad of [-1, 65536]) {
      expect(matchRunningCtrl(rec({ windSpeed: 1 }), { ...live, windSpeed: bad }, ON)).toMatchObject({ verdict: 'unverifiable' })
      expect(matchRunningCtrl(rec({ switch: 1 }), { ...live, switch: bad }, ON)).toMatchObject({ verdict: 'unverifiable' })
      expect(matchRunningCtrl(rec({ controlType: 1 }), { ...live, controlType: bad }, ON)).toMatchObject({ verdict: 'unverifiable' })
    }
  })
  it('connected 必须明确为 true：漏传按结果未知', () => {
    expect(matchRunningCtrl(rec({ windSpeed: 2 }), live, {} as never)).toMatchObject({ verdict: 'unknown' })
  })
  it('id 不符、空回包、解码后 {id:0}、只有错误文案的回包 → 全部无法核对', () => {
    for (const reply of [{ ...live, id: 9326461980 }, {}, { id: 0, controlType: 0, windSpeed: 0, switch: 0 }, null, { name: '该软件类型不支持此控制' }]) {
      expect(matchRunningCtrl(rec({ windSpeed: 2, switch: 0 }), reply as never, ON)).toEqual({ verdict: 'unverifiable', fields: { windSpeed: 'unverifiable', switch: 'unverifiable' } })
    }
  })
  it('混合字段按 verdictOf 汇总（未变化 > 无法核对 > 已生效）', () => {
    expect(matchRunningCtrl(rec({ windSpeed: 2, humiditySet: 50, switch: 1 }), live, ON))
      .toEqual({ verdict: 'unchanged', fields: { windSpeed: 'applied', humiditySet: 'unverifiable', switch: 'unchanged' } })
  })
  it('核对数据不对 → false', () => {
    expect(matchRunningCtrl(rec({}), live, ON)).toBe(false)
    expect(matchRunningCtrl({ ...rec({ windSpeed: 2 }), msg: 201 }, live, ON)).toBe(false)
    expect(matchRunningCtrl({ ...rec({ windSpeed: 2 }), deviceId: null }, live, ON)).toBe(false)
    expect(matchRunningCtrl({ ...rec({ windSpeed: 2 }), deviceId: 0 }, { ...live, id: 0 }, ON)).toBe(false)
    expect(matchRunningCtrl({ ...rec({ windSpeed: 2 }), deviceId: -3 }, { ...live, id: -3 }, ON)).toBe(false)
  })
})

describe('settable204：210 读到 -1 的那一项不能设置（后端 11/25 答复第 5 条）', () => {
  it('实测读数（humidity_set = -1）：只禁用湿度设定，其余照常', () => {
    expect(settable204(live)).toEqual({ controlType: null, dewPoint: null, humiditySet: BLOCK_204_NOT_SETTABLE, windSpeed: null, switch: null })
  })
  it('control_type = -1：控制类型、露点、湿度三项禁用；风速、开关照常', () => {
    expect(settable204({ ...live, controlType: -1, humiditySet: 50 })).toEqual({
      controlType: BLOCK_204_CONTROL_TYPE, dewPoint: BLOCK_204_CONTROL_TYPE, humiditySet: BLOCK_204_CONTROL_TYPE, windSpeed: null, switch: null,
    })
  })
  it('风速、开关读到 -1 也禁用；普通标量缺省 0、65536 不禁用；露点、湿度的 SetData 整个缺失 → 禁用', () => {
    expect(settable204({ ...live, windSpeed: -1, switch: -1 })).toMatchObject({ windSpeed: BLOCK_204_NOT_SETTABLE, switch: BLOCK_204_NOT_SETTABLE })
    expect(settable204({ id: ID })).toEqual({ controlType: null, dewPoint: BLOCK_204_NOT_SETTABLE, humiditySet: BLOCK_204_NOT_SETTABLE, windSpeed: null, switch: null })
    expect(settable204({ id: ID, dewPoint: 0, humiditySet: 0 })).toEqual({ controlType: null, dewPoint: null, humiditySet: null, windSpeed: null, switch: null })
    expect(settable204({ ...live, humiditySet: 65536 }).humiditySet).toBeNull()
  })
})

describe('blocked204（按后端 11/25 答复：不再整次拦截，只拦改了不能设置的项）', () => {
  it('读数为空、id 不符、解码后 {id:0}、设备 id 不合法 → 一律拦下', () => {
    const ok = { ...live, humiditySet: 50 }
    expect(blocked204(null, ID, ['switch'])).toBe(BLOCK_204_NO_READING)
    expect(blocked204({}, ID, ['switch'])).toBe(BLOCK_204_NO_READING)
    expect(blocked204({ id: 0, controlType: 0, dewPoint: 0, humiditySet: 0, windSpeed: 0 }, ID, ['switch'])).toBe(BLOCK_204_NO_READING)
    expect(blocked204({ ...ok, id: 9326461980 }, ID, ['switch'])).toBe(BLOCK_204_NO_READING)
    expect(blocked204({ ...ok, id: 0 }, 0, ['switch'])).toBe(BLOCK_204_NO_READING)
    expect(blocked204(ok, null, ['switch'])).toBe(BLOCK_204_NO_READING)
  })
  it('没改的项读到 -1 不影响下发（不变一律传 -1）：实测 humidity_set = -1 时改风速照发', () => {
    expect(blocked204(live, ID, ['windSpeed'])).toBeNull()
    expect(blocked204({ ...live, dewPoint: -1, windSpeed: -1 }, ID, ['switch'])).toBeNull()
  })
  it('control_type = -1：改风速、开关照发；改控制类型、露点、湿度拦下并说明是哪一项', () => {
    const ct = { ...live, controlType: -1, humiditySet: 50 }
    expect(blocked204(ct, ID, ['windSpeed', 'switch'])).toBeNull()
    expect(blocked204(ct, ID, ['controlType'])).toMatch(/「控制类型」不能设置/)
    expect(blocked204(ct, ID, ['dewPoint'])).toMatch(/「露点设定」不能设置/)
  })
  it('改的那一项 SetData 整个缺失：拦下；没改的缺失不影响', () => {
    const { dewPoint: _d, ...missing } = live
    expect(blocked204(missing, ID, ['dewPoint'])).toMatch(/「露点设定」不能设置，未下发/)
    expect(blocked204(missing, ID, ['windSpeed'])).toBeNull()
  })
  it('改了读到 -1 的那一项：拦下', () => {
    expect(blocked204(live, ID, ['humiditySet'])).toMatch(/「湿度设定」不能设置，未下发/)
  })
})

describe('checkSentRecord(204)', () => {
  it('露点、湿度设定值：65536、-100、超出合法范围一律拒绝；-1（不变）照常放行', () => {
    for (const bad of [65536, -100, 12.5, 18.5, 19, 0]) expect(checkSentRecord(rec({ dewPoint: bad })), String(bad)).toBe('设定值不在合法范围内，未下发')
    for (const bad of [65536, -100, 39, 61, 0]) expect(checkSentRecord(rec({ humiditySet: bad })), String(bad)).toBe('设定值不在合法范围内，未下发')
    expect(checkSentRecord(rec({ dewPoint: 13, humiditySet: -1 }))).toBeNull()
    expect(checkSentRecord(rec({ dewPoint: 17 }))).toBeNull()
    expect(checkSentRecord(rec({ dewPoint: 18 }))).toBeNull()
    expect(checkSentRecord(rec({ humiditySet: 40 }))).toBeNull()
    expect(checkSentRecord(rec({ humiditySet: 60, dewPoint: -1, windSpeed: 1 }))).toBeNull()
  })
  it('核对数据带了这台设备的可设范围（limits）：按它查，不按默认；只给一项时另一项按默认', () => {
    const limits = { dewPoint: { min: 14, max: 16 }, humiditySet: { min: 45, max: 70 } }
    expect(checkSentRecord({ ...rec({ dewPoint: 13.5 }), limits })).toBe('设定值不在合法范围内，未下发')
    expect(checkSentRecord({ ...rec({ dewPoint: 17 }), limits })).toBe('设定值不在合法范围内，未下发')
    expect(checkSentRecord({ ...rec({ dewPoint: 14 }), limits })).toBeNull()
    expect(checkSentRecord({ ...rec({ humiditySet: 42 }), limits })).toBe('设定值不在合法范围内，未下发')
    expect(checkSentRecord({ ...rec({ humiditySet: 70 }), limits })).toBeNull()
    expect(checkSentRecord({ ...rec({ humiditySet: 62 }), limits: { dewPoint: limits.dewPoint } })).toBe('设定值不在合法范围内，未下发')
    // 范围里的无效读数仍然发不出去
    for (const bad of [65536, -100]) expect(checkSentRecord({ ...rec({ humiditySet: bad }), limits })).toBe('设定值不在合法范围内，未下发')
  })
  it.each([
    ['多余的键', { windSpeed: { min: 0, max: 2 } }], ['min ≥ max', { dewPoint: { min: 18, max: 13 } }], ['负数', { dewPoint: { min: -1, max: 18 } }],
    ['大于 100', { humiditySet: { min: 40, max: 65536 } }], ['NaN', { dewPoint: { min: Number.NaN, max: 18 } }], ['多余的属性', { dewPoint: { min: 13, max: 18, step: 0.5 } }],
    ['不是对象', [13, 18]], ['缺 max', { dewPoint: { min: 13 } }],
  ])('limits 结构不对（%s）：不发', (_n, limits) => {
    expect(checkSentRecord({ ...rec({ dewPoint: 14 }), limits: limits as never })).toBe('核对数据不合规，未下发')
  })
  it('limits 随核对数据落盘，刷新后原样恢复；落盘里的 limits 结构不对整条作废', () => {
    const base = { v: 1, op: 'x', keys: ['screen:S'], projectId: 'p', userId: 'u', sentAt: Date.now() - 1000, ...rec({ dewPoint: 14 }) }
    const limits = { dewPoint: { min: 13, max: 18 }, humiditySet: { min: 45, max: 60 } }
    expect(parseStored(JSON.stringify({ ...base, limits }))?.limits).toEqual(limits)
    expect(parseStored(JSON.stringify(base))?.limits).toBeUndefined()
    expect(parseStored(JSON.stringify({ ...base, limits: { dewPoint: { min: 18, max: 13 } } }))).toBeNull()
    expect(parseStored(JSON.stringify({ ...base, limits: { other: { min: 1, max: 2 } } }))).toBeNull()
  })
  it('deviceId 为 null、0、负数、小数 → 拒绝', () => {
    for (const deviceId of [null, 0, -5, 1.5]) expect(checkSentRecord({ ...rec({ windSpeed: 1 }), deviceId })).toMatch(/没有读到新风设备 id.*未下发/)
  })
  it('正常记录通过；没有改动、枚举越界、设定值非有限数 → 拒绝', () => {
    expect(checkSentRecord(rec({ windSpeed: 1 }))).toBeNull()
    expect(checkSentRecord(rec({ dewPoint: 14.5, controlType: 1 }))).toBeNull()
    expect(checkSentRecord(rec({}))).toMatch(/没有要下发的改动/)
    expect(checkSentRecord(rec({ windSpeed: 3 }))).toMatch(/不合规/)
    expect(checkSentRecord(rec({ controlType: 2 }))).toMatch(/不合规/)
    expect(checkSentRecord(rec({ switch: 2 }))).toMatch(/不合规/)
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(checkSentRecord(rec({ dewPoint: bad }))).toMatch(/不合规/)
      expect(checkSentRecord(rec({ humiditySet: bad }))).toMatch(/不合规/)
    }
  })
  it('只认 204 的五个字段：未知 / 拼错的键 → 拒绝', () => {
    expect(checkSentRecord({ msg: 204, deviceId: ID, target: { windSpead: 1 } })).toMatch(/不合规/)
    expect(checkSentRecord({ msg: 204, deviceId: ID, target: { ...NONE, windSpeed: 1, extra: -1 } })).toMatch(/不合规/)
    expect(checkSentRecord({ msg: 204, deviceId: ID, target: { ...NONE, name: 'x' } as never })).toMatch(/不合规/)
    expect(checkSentRecord({ msg: 204, deviceId: ID, target: { ...NONE, windSpeed: 1, switch: '1' } as never })).toMatch(/不合规/)
    expect(checkSentRecord({ msg: 204, deviceId: ID, target: { ...NONE, windSpeed: 1, dewPoint: true } as never })).toMatch(/不合规/)
  })
})
