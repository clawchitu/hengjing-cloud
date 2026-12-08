import { MODE_UNCHANGED } from '@/api/ctrl'
import { describe, expect, it } from 'vitest'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { DEFAULT_TEMP_RANGE, MODE_OPTIONS, TEMP_MAX, TEMP_MIN, TEMP_STEP, TEXT } from '../constants'
import { changedFields, checkTemp, clampTemp, describeQuery, isUnchanged203, resolveTempRange, tempAvailability, validateUnified, type UnifiedContext } from '../rules'
import { KEEP_FRESH } from '@/api/__tests__/setDataFixtures'

const ctx = (p: Partial<UnifiedContext> = {}): UnifiedContext => ({ projectId: 'p-0000000000000001', projectCode: '240829001', projectName: '测试项目0829', appCode: 1, online: true, ...p })

describe('常量', () => {
  it('温度 16–30°C，步长 0.5', () => {
    expect([TEMP_MIN, TEMP_MAX, TEMP_STEP]).toEqual([16, 30, 0.5])
    expect(DEFAULT_TEMP_RANGE).toEqual({ min: 16, max: 30, step: 0.5 })
    expect(Object.isFrozen(DEFAULT_TEMP_RANGE)).toBe(true)
  })
  it('运行模式固定 5 种：夏季 2、冬季 3、除湿 5、通风 4、自动 100，不含 0（不变）（后端 11/26 08:34）', () => {
    expect(MODE_OPTIONS.map((o) => [o.label, o.value])).toEqual([['夏季', 2], ['冬季', 3], ['除湿', 5], ['通风', 4], ['自动', 100]])
    expect(MODE_OPTIONS.map((o) => o.value)).not.toContain(0)
  })
})

describe('app_code 规则', () => {
  it.each([1, 4, 6, 7, 8, 9, 11, 1000])('黑名单（负责人 11/26 08:47；8 按 1，后端 12/8）：%s 和 1 一样可设温度', (code) => expect(tempAvailability(code)).toEqual({ enabled: true }))
  it.each([12])('%s 禁用温度', (code) => expect(tempAvailability(code)).toEqual({ enabled: false, reason: TEXT.tempDisabledByApp }))
  it.each([0, NaN, -1, 1.5, null, undefined])('缺失或无效（%s）按未知处理、禁用', (code) => {
    expect(tempAvailability(code as number)).toEqual({ enabled: false, reason: TEXT.tempDisabledUnknownApp })
  })
  it('app 8 按 1（后端 12/8）：温度、房间开关都可下发', () => {
    expect(validateUnified({ roomTemp: 24, roomSwitch: 1 }, ctx({ appCode: 8 }))).toEqual({ ok: true, query: { systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: 1, roomTemp: 24, ...KEEP_FRESH } })
  })
  it.each([12])('app %s：带温度的下发被拒，开关和模式照常可下发', (appCode) => {
    expect(validateUnified({ roomTemp: 24 }, ctx({ appCode }))).toMatchObject({ ok: false, errors: [TEXT.tempDisabledByApp] })
    const v = validateUnified({ roomSwitch: 1, systemSwitch: 0, systemMode: Mode.OPERATION_MODE_AUTO }, ctx({ appCode }))
    expect(v).toEqual({ ok: true, query: { systemSwitch: 0, systemMode: 100, roomSwitch: 1, roomTemp: -1, ...KEEP_FRESH } })
  })
  it('app 1：温度可下发', () => {
    expect(validateUnified({ roomTemp: 24.5 }, ctx())).toEqual({ ok: true, query: { systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: 24.5, ...KEEP_FRESH } })
  })
})

describe('温度范围与步进', () => {
  it.each([16, 16.5, 25, 29.5, 30])('%s 合法', (t) => expect(checkTemp(t)).toBeNull())
  it.each([15.5, 30.5, -1, 100])('%s 超范围', (t) => expect(checkTemp(t)).toBe(TEXT.tempOutOfRange(DEFAULT_TEMP_RANGE)))
  it.each([16.2, 24.25, 29.9])('%s 不在步进上', (t) => expect(checkTemp(t)).toBe(TEXT.tempBadStep(DEFAULT_TEMP_RANGE)))
  it.each([NaN, Infinity, '24', null])('%s 无效', (t) => expect(checkTemp(t)).toBe(TEXT.tempNotNumber))
  it('后端给范围时按后端；缺项逐项回退；不合理整体回退', () => {
    expect(resolveTempRange({ min: 18, max: 28, step: 1 })).toEqual({ min: 18, max: 28, step: 1 })
    expect(resolveTempRange({ max: 26 })).toEqual({ min: 16, max: 26, step: 0.5 })
    expect(resolveTempRange({ min: 30, max: 16 })).toEqual(DEFAULT_TEMP_RANGE)
    expect(resolveTempRange({ step: 0 })).toEqual(DEFAULT_TEMP_RANGE)
    expect(resolveTempRange(null)).toEqual(DEFAULT_TEMP_RANGE)
    expect(validateUnified({ roomTemp: 29 }, ctx({ tempRange: { max: 28 } }))).toMatchObject({ ok: false })
  })
  it('clampTemp 收进范围并对齐步进', () => {
    expect(clampTemp(10)).toBe(16)
    expect(clampTemp(31)).toBe(30)
    expect(clampTemp(24.3)).toBe(24.5)
    expect(clampTemp(24.2)).toBe(24)
    expect(clampTemp(NaN)).toBe(16)
  })
})

describe('离线拦截', () => {
  it.each([false, undefined, null])('online=%s 不允许下发', (online) => {
    const v = validateUnified({ roomSwitch: 1 }, ctx({ online: online as boolean }))
    expect(v).toMatchObject({ ok: false, errors: [TEXT.offline] })
  })
  it('没有项目', () => {
    expect(validateUnified({ roomSwitch: 1 }, null)).toMatchObject({ ok: false, errors: [TEXT.noProject] })
    expect(validateUnified({ roomSwitch: 1 }, ctx({ projectId: '' }))).toMatchObject({ ok: false, errors: [TEXT.noProject] })
  })
})

describe('-1 填充', () => {
  it('不改的字段一律 -1，模式不改为 0', () => {
    expect(validateUnified({ systemSwitch: 1 }, ctx())).toEqual({ ok: true, query: { systemSwitch: 1, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH } })
    expect(validateUnified({ roomSwitch: 0 }, ctx())).toEqual({ ok: true, query: { systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: 0, roomTemp: -1, ...KEEP_FRESH } })
    expect(validateUnified({ systemMode: Mode.OPERATION_MODE_SUMMER }, ctx())).toEqual({ ok: true, query: { systemSwitch: -1, systemMode: 2, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH } })
  })
  it('显式 undefined 也算不变', () => {
    expect(validateUnified({ systemSwitch: undefined, roomTemp: undefined, roomSwitch: 1 }, ctx())).toMatchObject({ ok: true, query: { systemSwitch: -1, roomTemp: -1 } })
  })
  it('0（关闭）不会被当成不变', () => {
    expect(validateUnified({ systemSwitch: 0, roomSwitch: 0 }, ctx())).toMatchObject({ ok: true, query: { systemSwitch: 0, roomSwitch: 0 } })
  })
  it('全部不变不允许下发', () => {
    expect(validateUnified({}, ctx())).toMatchObject({ ok: false, errors: [TEXT.noChanges] })
  })
})

describe('其他校验', () => {
  it('开关只认 0/1', () => {
    expect(validateUnified({ systemSwitch: 2 as never }, ctx())).toMatchObject({ ok: false, errors: [TEXT.badSwitch(TEXT.systemSwitch)] })
    expect(validateUnified({ roomSwitch: -1 as never }, ctx())).toMatchObject({ ok: false, errors: expect.arrayContaining([TEXT.badSwitch(TEXT.roomSwitch)]) })
    expect(validateUnified({ roomSwitch: true as never }, ctx())).toMatchObject({ ok: false })
  })
  it('模式必须是列出的值', () => {
    expect(validateUnified({ systemMode: 7 as Mode }, ctx())).toMatchObject({ ok: false, errors: [TEXT.badMode] })
    // 0 = OPERATION_MODE_NONE = 不变，等同于没选；-1 不在枚举里（#60 传 -1：后端报 unknown enum、504），按无效拒绝
    expect(MODE_UNCHANGED).toBe(0)
    expect(validateUnified({ systemMode: -1 as Mode }, ctx())).toMatchObject({ ok: false, errors: [TEXT.badMode] })
    expect(validateUnified({ systemMode: -1 as Mode, roomSwitch: 1 }, ctx())).toMatchObject({ ok: false, errors: [TEXT.badMode] })
    expect(validateUnified({ systemMode: 0 as Mode, roomSwitch: 1 }, ctx())).toMatchObject({ ok: true, query: { systemSwitch: -1, systemMode: 0, roomSwitch: 1, roomTemp: -1, ...KEEP_FRESH } })
    expect(validateUnified({ systemMode: MODE_UNCHANGED }, ctx())).toMatchObject({ ok: false, errors: [TEXT.noChanges] })
    expect(validateUnified({ systemMode: MODE_UNCHANGED as Mode, roomSwitch: 1 }, ctx())).toMatchObject({ ok: true, query: { systemMode: MODE_UNCHANGED, roomSwitch: 1 } })
  })
  it('关闭房间同时设温度：可以（后端 11/25 答复第 16 条：房间关着温度也会生效，开启后按此温度运行）', () => {
    expect(validateUnified({ roomSwitch: 0, roomTemp: 24 }, ctx())).toMatchObject({ ok: true, query: { roomSwitch: 0, roomTemp: 24, systemSwitch: -1 } })
  })
  it('describeQuery 只列有改动的项', () => {
    expect(describeQuery({ systemSwitch: -1, systemMode: 100, roomSwitch: 0, roomTemp: -1, ...KEEP_FRESH })).toEqual([
      { label: TEXT.systemMode, value: '自动' },
      { label: TEXT.roomSwitch, value: TEXT.off },
    ])
    expect(describeQuery({ systemSwitch: 1, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: 25.5, ...KEEP_FRESH })).toEqual([
      { label: TEXT.systemSwitch, value: TEXT.on },
      { label: TEXT.roomTemp, value: '25.5°C' },
    ])
  })
})

describe('changedFields / isUnchanged203', () => {
  it('只列改了的字段：运行模式不变是 0，其余不变是 -1', () => {
    expect(changedFields({ systemSwitch: 1, systemMode: 100, roomSwitch: -1, roomTemp: 24.5, ...KEEP_FRESH })).toEqual(['systemSwitch', 'systemMode', 'roomTemp'])
    expect(changedFields({ systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH })).toEqual([])
    // 开关的 0 是「关」，是真实改动
    expect(changedFields({ systemSwitch: 0, systemMode: MODE_UNCHANGED, roomSwitch: 0, roomTemp: -1, ...KEEP_FRESH })).toEqual(['systemSwitch', 'roomSwitch'])
    expect(isUnchanged203('systemMode', 0)).toBe(true)
    expect(isUnchanged203('systemMode', -1)).toBe(false)
    expect(isUnchanged203('roomTemp', 0)).toBe(false)
  })
})

describe('校验问题带固定代码', () => {
  it('issues 与 errors 一一对应', () => {
    const v = validateUnified({ roomTemp: 24, roomSwitch: 0 }, ctx({ online: false, appCode: 12 }))
    expect(v).toMatchObject({ ok: false, issues: [{ code: 'OFFLINE' }, { code: 'TEMP_DISABLED' }] })
  })
})
