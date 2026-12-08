import { MODE_UNCHANGED } from '@/api/ctrl'
import { describe, expect, it } from 'vitest'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { DEFAULT_TEMP_RANGE, MODE_OPTIONS, TEMP_MAX, TEMP_MIN, TEMP_STEP, TEXT } from '../constants'
import { changedFields, isStoredQuery203, checkTemp, clampTemp, describeQuery, echoMismatches, echoVerdict, resolveTempRange, tempAvailability, validateUnified, type UnifiedContext } from '../rules'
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

describe('echoMismatches（逐字段核对）', () => {
  const q = { systemSwitch: 1, systemMode: 100, roomSwitch: -1, roomTemp: 24.5, ...KEEP_FRESH }
  it('只核对下发了的字段，一致时为空', () => {
    expect(echoMismatches(q, { systemSwitch: 1, systemMode: 100, roomSwitch: 0, roomTemp: 24.500001 })).toEqual([])
  })
  it('不一致、没读到分别给出字段和说明', () => {
    expect(echoMismatches(q, { systemSwitch: 0, systemMode: null, roomTemp: 22 })).toEqual([
      { field: 'systemSwitch', kind: 'differ', message: TEXT.echoDiffer(TEXT.systemSwitch, TEXT.on, TEXT.off) },
      { field: 'systemMode', kind: 'missing', message: TEXT.echoMissing(TEXT.systemMode) },
      { field: 'roomTemp', kind: 'differ', message: TEXT.echoDiffer(TEXT.roomTemp, '24.5°C', '22°C') },
    ])
  })
  it('不给键 = 回读接口读不到（未核对 unreadable）；给 null = 设备没回报（missing）', () => {
    expect(echoMismatches({ systemSwitch: 1, systemMode: MODE_UNCHANGED, roomSwitch: 1, roomTemp: -1, ...KEEP_FRESH }, { roomSwitch: null })).toEqual([
      { field: 'systemSwitch', kind: 'unreadable', message: TEXT.echoUnreadable(TEXT.systemSwitch) },
      { field: 'roomSwitch', kind: 'missing', message: TEXT.echoMissing(TEXT.roomSwitch) },
    ])
  })
  it('逐房间核对：有读到不一致 → differ（标出几个房间）；有房间没回报 → 另记 missing；全部一致 → 空', () => {
    const q2 = { systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: 1, roomTemp: -1, ...KEEP_FRESH }
    expect(echoMismatches(q2, { roomSwitch: null, perRoom: { roomSwitch: [1, 0, null] } })).toEqual([
      { field: 'roomSwitch', kind: 'differ', message: TEXT.echoDiffer(TEXT.roomSwitch, TEXT.on, TEXT.off) + TEXT.echoPart(3, 1) },
      { field: 'roomSwitch', kind: 'missing', message: TEXT.echoMissing(TEXT.roomSwitch) },
    ])
    expect(echoMismatches(q2, { roomSwitch: null, perRoom: { roomSwitch: [1, null] } })).toEqual([{ field: 'roomSwitch', kind: 'missing', message: TEXT.echoMissing(TEXT.roomSwitch) }])
    expect(echoMismatches(q2, { roomSwitch: null, perRoom: { roomSwitch: [] } })).toEqual([{ field: 'roomSwitch', kind: 'missing', message: TEXT.echoMissing(TEXT.roomSwitch) }])
    expect(echoMismatches(q2, { roomSwitch: 1, perRoom: { roomSwitch: [1, 1] } })).toEqual([])
    // 同一字段既有不一致、又有没回报：两条都记
    expect(echoMismatches(q2, { roomSwitch: null, perRoom: { roomSwitch: [0, null] } }).map((m) => m.kind)).toEqual(['differ', 'missing'])
  })
  it('echoVerdict：有 differ → unchanged；只有 missing / unreadable → unverifiable；空 → applied', () => {
    expect(echoVerdict([])).toBe('applied')
    expect(echoVerdict([{ field: 'roomTemp', kind: 'differ', message: '' }])).toBe('unchanged')
    // 混合：排序 B（Fable 11/25）结果未知 > 未变化 > 无法核对 > 已生效
    expect(echoVerdict([{ field: 'roomSwitch', kind: 'missing', message: '' }, { field: 'roomTemp', kind: 'differ', message: '' }])).toBe('unchanged')
    expect(echoVerdict([{ field: 'systemSwitch', kind: 'unreadable', message: '' }, { field: 'roomSwitch', kind: 'differ', message: '' }])).toBe('unchanged')
    expect(echoVerdict([{ field: 'systemSwitch', kind: 'unreadable', message: '' }])).toBe('unverifiable')
    // 有离线房间、没有不一致 → 结果未知
    expect(echoVerdict([], { roomSwitch: 1, offline: 1 })).toBe('unknown')
    // 有离线房间又有不一致：结果未知比未变化更不确定
    expect(echoVerdict([{ field: 'roomSwitch', kind: 'differ', message: '' }], { offline: 1 })).toBe('unknown')
  })
  it('回读为空：所有下发字段都算没读到', () => {
    expect(echoMismatches(q, null).map((m) => [m.field, m.kind])).toEqual([['systemSwitch', 'missing'], ['systemMode', 'missing'], ['roomTemp', 'missing']])
  })
  it('开关回读到异常值时显示原始数字', () => {
    expect(echoMismatches({ systemSwitch: 0, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH }, { systemSwitch: 2 })[0].message).toBe(TEXT.echoDiffer(TEXT.systemSwitch, TEXT.off, '2'))
  })
  it('全是不变时不核对任何字段；changedFields 只列改了的', () => {
    expect(echoMismatches({ systemSwitch: -1, systemMode: MODE_UNCHANGED, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH }, {})).toEqual([])
    expect(changedFields(q)).toEqual(['systemSwitch', 'systemMode', 'roomTemp'])
  })
})

describe('校验问题带固定代码', () => {
  it('issues 与 errors 一一对应', () => {
    const v = validateUnified({ roomTemp: 24, roomSwitch: 0 }, ctx({ online: false, appCode: 12 }))
    expect(v).toMatchObject({ ok: false, issues: [{ code: 'OFFLINE' }, { code: 'TEMP_DISABLED' }] })
  })
})

describe('isStoredQuery203（页面存下的锁引用）', () => {
  const q = (systemMode: unknown) => ({ systemSwitch: -1, systemMode, roomSwitch: 1, roomTemp: -1 })
  it('运行模式 0（不变）和可选模式保留；旧版本（#60）存下的 -1、枚举外的值、缺字段、非数值丢掉', () => {
    expect(isStoredQuery203(q(0))).toBe(true)
    expect(isStoredQuery203(q(100))).toBe(true)
    expect(isStoredQuery203(q(-1))).toBe(false)
    expect(isStoredQuery203(q(7))).toBe(false)
    // 11/26 停用的 9 种（曾经可下发，旧标签页里可能存着）：锁引用丢掉，行照常显示
    for (const m of [6, 8, 9, 10, 11, 12, 13, 14, 15]) expect(isStoredQuery203(q(m)), String(m)).toBe(false)
    for (const m of [2, 3, 4, 5]) expect(isStoredQuery203(q(m)), String(m)).toBe(true)
    expect(isStoredQuery203(q('0'))).toBe(false)
    expect(isStoredQuery203({ systemSwitch: -1, systemMode: 0, roomSwitch: 1 })).toBe(false)
    expect(isStoredQuery203(null)).toBe(false)
  })
})
