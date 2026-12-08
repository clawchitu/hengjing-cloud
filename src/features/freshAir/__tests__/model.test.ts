import { describe, expect, it } from 'vitest'
import { decodeReply, encodeMessage } from '@/api/ctrl'
import * as pb from '@/api/gen/ctrl200_pb.js'
import { ApiError } from '@/api/errors'
import { BLOCK_204_CONTROL_TYPE, BLOCK_204_NOT_SETTABLE, FIELDS_204, settable204 } from '@/api/writeLockVerify'
import { DEFAULT_LIMITS, fieldBlock, fieldOf, rangeText, setpointRange, SettingsMismatch, TEXT_CT_INVALID, TEXT_FIELD_INVALID, toSettingsView, toUnitViews, type Raw202, type Raw210 } from '../model'
import { ID_240829001, ID_260911001, R202_240829001, R202_260911001, R210_240829001, R210_260911001 } from './fixtures'
import { flat210 } from '@/api/__tests__/setDataFixtures'
import { LIVE_210_260911001 } from '@/api/__tests__/live1208'

const d202 = (b64: string) => decodeReply(pb.FreshDehumidifierGetReplySchema, b64) as Raw202
const d210 = (b64: string) => decodeReply(pb.RunningCtrlGetReplySchema, b64) as Raw210
const enc202 = (data: object[]) => d202(encodeMessage(pb.FreshDehumidifierGetReplySchema, { data }))

describe('202 真实回包解码 → UnitView', () => {
  it('260911001：设备 id 取自 202，缺省 0 是有效读数，滤网按天数和百分比', () => {
    // 这份回包是 11/25 抓的，那时屏按 0–1 的比例传，filter_life_p = 1；按 12/8 的新口径（百分比整数）读出来就是 1%

    const [u, ...rest] = toUnitViews(d202(R202_260911001))
    expect(rest).toEqual([])
    expect(u).toMatchObject({
      key: String(ID_260911001), deviceId: ID_260911001, name: '',
      supplyTemp: 0, returnTemp: 0, windLevel: 0, fanSpeed: 0, compressorStatus: 0, compressorFreq: 20,
      filter: { days: 100, percent: 1 }, filterRunning: 0, runningMode: '制热', runningTime: 0, on: false, connected: true,
    })
  })
  it('240829001：另一台设备 id，running_time 1', () => {
    expect(toUnitViews(d202(R202_240829001))).toMatchObject([{ deviceId: ID_240829001, runningMode: '除湿', runningTime: 1, connected: true }])
  })
  it('65536、-100 → null；running_mode 空串；is_connected 缺省为未连接', () => {
    const [u] = toUnitViews(enc202([{ id: 7, supplyTemp: 65536, returnTemp: -100, dehumidifierFreq: 65536, filterLife: -100, filterLifeP: 65536, switch: 1 }]))
    expect(u).toMatchObject({ supplyTemp: null, returnTemp: null, compressorFreq: null, filter: { days: null, percent: null }, runningMode: '', on: true, connected: false })
    // 开关：0 / 缺省是关，-100 等无效读数是 null（不能当成关）
    expect(toUnitViews(enc202([{ id: 8, switch: 0 }, { id: 9 }, { id: 10, switch: -100 }, { id: 12, switch: 2 }])).map((x) => x.on)).toEqual([false, false, null, null])
  })
  it('202 的 -1 读数也转成 null（plan S10a）', () => {
    const [u] = toUnitViews(enc202([{ id: 7, supplyTemp: -1, returnTemp: -1, windLevel: -1, windSpeed: -1, dehumidifierStatus: -1, dehumidifierFreq: -1, filterRunning: -1, runningTime: -1 }]))
    expect([u.supplyTemp, u.returnTemp, u.windLevel, u.fanSpeed, u.compressorStatus, u.compressorFreq, u.filterRunning, u.runningTime]).toEqual([null, null, null, null, null, null, null, null])
  })
  it('设备 id 无效或重复：deviceId 为 null（不能拿去读 210），键不重复', () => {
    const list = toUnitViews(enc202([{ id: 5, name: 'a' }, { id: 5, name: 'b' }, { name: '缺省 0' }, { id: -3 }, { id: 9 }]))
    expect(list.map((u) => u.deviceId)).toEqual([null, null, null, null, 9])
    expect(new Set(list.map((u) => u.key)).size).toBe(5)
  })
  it('空回包 → 空列表', () => {
    expect(toUnitViews(d202(''))).toEqual([])
    expect(toUnitViews(null)).toEqual([])
  })
})

describe('210 真实回包解码 → SettingsView（三类标注）', () => {
  it('260911001：湿度设定 -1 不可设置，其余可设置；缺省 0 是真实读数', () => {
    const v = toSettingsView(d210(R210_260911001), ID_260911001)
    expect(v).toEqual({
      deviceId: ID_260911001, name: 'TXFS500', canChange: false,
      fields: {
        controlType: { state: 'settable', value: 0 },
        dewPoint: { state: 'settable', value: 13 },
        humiditySet: { state: 'unsettable', value: null },
        windSpeed: { state: 'settable', value: 2 },
        switch: { state: 'settable', value: 0 },
      },
      limits: { dewPoint: { min: 8, max: 16, step: 0.5, reported: true }, humiditySet: { min: 35, max: 70, step: 1, reported: true } },
    })
    expect(fieldBlock(v, 'humiditySet')).toBe(BLOCK_204_NOT_SETTABLE)
    expect(fieldBlock(v, 'windSpeed')).toBeNull()
  })
  it('-100 / 65536 / 枚举外 → 无效；-1 → 不可设置；0 → 可设置', () => {
    expect(fieldOf('dewPoint', -100)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('humiditySet', 65536)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('dewPoint', Number.NaN)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('windSpeed', 3)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('switch', 2)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('controlType', 5)).toEqual({ state: 'invalid', value: null })
    expect(fieldOf('windSpeed', -1)).toEqual({ state: 'unsettable', value: null })
    expect(fieldOf('dewPoint', 0)).toEqual({ state: 'settable', value: 0 })
    expect(fieldOf('switch', undefined)).toEqual({ state: 'settable', value: 0 })
  })
  it('control_type 1 露点控制、can_change 为真', () => {
    const v = toSettingsView(flat210({ id: 3, controlType: 1, dewPoint: 12.5, humiditySet: 50, windSpeed: 1, switch: 1, canChange: true }), 3)
    expect(v.fields.controlType).toEqual({ state: 'settable', value: 1 })
    expect(v.canChange).toBe(true)
    for (const f of FIELDS_204) expect(fieldBlock(v, f)).toBeNull()
  })
  it('control_type = -1：只禁用控制类型、露点、湿度；风速、开关照常可设（后端答复第 5 条）', () => {
    const v = toSettingsView(flat210({ id: 3, controlType: -1, dewPoint: 12, humiditySet: 50, windSpeed: 1, switch: 1 }), 3)
    expect(v.fields).toMatchObject({ controlType: { state: 'unsettable' }, dewPoint: { state: 'unsettable' }, humiditySet: { state: 'unsettable' }, windSpeed: { state: 'settable', value: 1 }, switch: { state: 'settable', value: 1 } })
    expect(fieldBlock(v, 'controlType')).toBe(BLOCK_204_NOT_SETTABLE)
    expect(fieldBlock(v, 'dewPoint')).toBe(BLOCK_204_CONTROL_TYPE)
    expect(fieldBlock(v, 'humiditySet')).toBe(BLOCK_204_CONTROL_TYPE)
    expect(fieldBlock(v, 'windSpeed')).toBeNull()
    expect(fieldBlock(v, 'switch')).toBeNull()
    expect(settable204(flat210({ id: 3, controlType: -1, dewPoint: 12, humiditySet: 50, windSpeed: 1, switch: 1 }))).toMatchObject({ windSpeed: null, switch: null })
  })
  it('control_type = -1 时，露点 / 湿度本身是无效读数的保留 invalid', () => {
    const v = toSettingsView(flat210({ id: 3, controlType: -1, dewPoint: -100, humiditySet: 65536 }), 3)
    expect([v.fields.dewPoint.state, v.fields.humiditySet.state]).toEqual(['invalid', 'invalid'])
    const w = toSettingsView(flat210({ id: 3, controlType: -1, dewPoint: -100, humiditySet: 40 }), 3)
    expect([w.fields.dewPoint.state, w.fields.humiditySet.state]).toEqual(['invalid', 'unsettable'])
    expect(fieldBlock(w, 'dewPoint')).toBe(BLOCK_204_CONTROL_TYPE)
  })
  it('control_type 无效（-100）：控制类型、露点、湿度禁用；风速、开关照常', () => {
    const v = toSettingsView(flat210({ id: 3, controlType: -100, dewPoint: 12, humiditySet: 50, windSpeed: 2, switch: 0 }), 3)
    expect(v.fields.controlType.state).toBe('invalid')
    expect([v.fields.dewPoint.state, v.fields.humiditySet.state]).toEqual(['unsettable', 'unsettable'])
    expect(fieldBlock(v, 'controlType')).toBe(TEXT_FIELD_INVALID)
    expect(fieldBlock(v, 'dewPoint')).toBe(TEXT_CT_INVALID)
    expect(fieldBlock(v, 'windSpeed')).toBeNull()
    expect(fieldBlock(v, 'switch')).toBeNull()
  })
  it('标注与 settable204 一致：读数有效时，不可设置 ⇔ settable204 给出原因', () => {
    const cases: Raw210[] = [
      d210(R210_260911001),
      flat210({ id: 3, controlType: -1, dewPoint: 1, humiditySet: 2, windSpeed: -1, switch: 0 }),
      flat210({ id: 3, controlType: 1, dewPoint: -1, humiditySet: 40, windSpeed: 0, switch: -1 }),
    ]
    for (const raw of cases) {
      const v = toSettingsView(raw, 3 === raw.id ? 3 : ID_260911001)
      const s = settable204(raw)
      for (const f of FIELDS_204) expect(v.fields[f].state === 'unsettable').toBe(s[f] !== null)
    }
  })
  it('已知差异：-100 / 65536 这里记 invalid 并禁用（更严），settable204 不因此禁用（规则草稿 4.1 已写明）', () => {
    const raw = flat210({ id: 3, controlType: 1, dewPoint: 65536, humiditySet: -100 })
    const v = toSettingsView(raw, 3)
    expect([v.fields.dewPoint.state, v.fields.humiditySet.state]).toEqual(['invalid', 'invalid'])
    expect(fieldBlock(v, 'dewPoint')).not.toBeNull()
    expect(settable204(raw).dewPoint).toBeNull()
  })
  it('240829001 的「不支持」回包：decodeReply 抛 ctrl 错误，文案原样', () => {
    expect(() => d210(R210_240829001)).toThrow(ApiError)
    expect(() => d210(R210_240829001)).toThrow('该软件类型不支持此控制')
  })
  it('回包 id 与请求不符、空回包：抛 SettingsMismatch，不当成读数', () => {
    expect(() => toSettingsView(d210(R210_260911001), ID_240829001)).toThrow(SettingsMismatch)
    expect(() => toSettingsView(d210(''), ID_260911001)).toThrow(SettingsMismatch)
    expect(() => toSettingsView(null, ID_260911001)).toThrow(SettingsMismatch)
    expect(() => toSettingsView({ id: 0 }, 0)).toThrow(SettingsMismatch)
  })
})

describe('露点、湿度的可设范围（setpointRange）', () => {
  it('默认范围：露点 13–18（步长 0.5）、湿度 40–60（步长 1）', () => {
    expect(DEFAULT_LIMITS).toEqual({ dewPoint: { min: 13, max: 18, step: 0.5 }, humiditySet: { min: 40, max: 60, step: 1 } })
  })
  it('控制屏给了 min / max 就用它', () => {
    expect(setpointRange('dewPoint', { value: 13, min: 13, max: 18 })).toEqual({ min: 13, max: 18, step: 0.5, reported: true })
    expect(setpointRange('humiditySet', { value: 55, min: 45, max: 60 })).toEqual({ min: 45, max: 60, step: 1, reported: true })
  })
  it.each([
    ['SetData 缺失', undefined], ['null', null], ['min、max 都没给（都按 0）', { value: 13 }], ['min = max', { min: 15, max: 15 }], ['min > max', { min: 18, max: 13 }],
    ['max 没给', { min: 13 }], ['min 没给（只有 max）', { value: 13, max: 18 }], ['min 是 0', { min: 0, max: 18 }], ['-1', { min: -1, max: 18 }], ['-100', { min: 13, max: -100 }], ['65536', { min: 13, max: 65536 }], ['NaN', { min: Number.NaN, max: 18 }],
    ['Infinity', { min: 13, max: Number.POSITIVE_INFINITY }], ['负数', { min: -5, max: 18 }], ['大于 100', { min: 13, max: 255 }], ['字符串', { min: '13', max: '18' }],
    ['收到步长上之后不到两个值', { min: 13.1, max: 13.9 }],
  ])('%s → 默认范围，reported = false', (_n, d) => {
    expect(setpointRange('dewPoint', d)).toEqual({ min: 13, max: 18, step: 0.5, reported: false })
    expect(setpointRange('humiditySet', d)).toEqual({ min: 40, max: 60, step: 1, reported: false })
  })
  it('min / max 不在步长上：向范围内收，不越界', () => {
    expect(setpointRange('dewPoint', { min: 13.2, max: 17.8 })).toEqual({ min: 13.5, max: 17.5, step: 0.5, reported: true })
    expect(setpointRange('humiditySet', { min: 44.5, max: 60.4 })).toEqual({ min: 45, max: 60, step: 1, reported: true })
    // float32 误差不算不在步长上
    expect(setpointRange('dewPoint', { min: Math.fround(13.5), max: Math.fround(17.5) })).toMatchObject({ min: 13.5, max: 17.5 })
  })
  it('rangeText', () => {
    expect(rangeText('dewPoint', DEFAULT_LIMITS.dewPoint)).toBe('13.0–18.0 °C')
    expect(rangeText('humiditySet', { min: 45, max: 60, step: 1 })).toBe('45–60 %RH')
  })
  it('12/8 实测 260911001 的 210：范围取回包里的 13–18 / 45–60', () => {
    const v = toSettingsView(d210(LIVE_210_260911001.trim()), ID_260911001)
    expect(v.limits).toEqual({ dewPoint: { min: 13, max: 18, step: 0.5, reported: true }, humiditySet: { min: 45, max: 60, step: 1, reported: true } })
    expect(v.fields).toMatchObject({ controlType: { value: 1 }, dewPoint: { value: 13 }, humiditySet: { value: 55 }, switch: { state: 'settable', value: 0 } })
  })
})
