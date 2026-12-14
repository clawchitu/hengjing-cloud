import { MODE_UNCHANGED } from '@/api/ctrl'
import { describe, expect, it } from 'vitest'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { DEFAULT_TEMP_RANGE, modeOptionsOf, TEMP_MAX, TEMP_MIN, TEMP_STEP, TEXT } from '../constants'
import { changedFields, checkSetValue, checkTemp, clampSetValue, clampTemp, describeQuery, formOf, isUnchanged203, resolveTempRange, tempAvailability, UNIFIED_FIELDS, validateUnified, type UnifiedContext, type UnifiedDraft } from '../rules'
import { checkUnifiedValues, UNIFIED_DEW_RANGE, UNIFIED_HUMIDITY_RANGE } from '@/api/values'
import { KEEP_FRESH } from '@/api/__tests__/setDataFixtures'

const ctx = (p: Partial<UnifiedContext> = {}): UnifiedContext => ({ projectId: 'p-0000000000000001', projectCode: '240829001', projectName: '测试项目0829', appCode: 1, online: true, ...p })

describe('常量', () => {
  it('温度 16–30°C，步长 0.5', () => {
    expect([TEMP_MIN, TEMP_MAX, TEMP_STEP]).toEqual([16, 30, 0.5])
    expect(DEFAULT_TEMP_RANGE).toEqual({ min: 16, max: 30, step: 0.5 })
    expect(Object.isFrozen(DEFAULT_TEMP_RANGE)).toBe(true)
  })
  it('三套表单的运行模式（12/8 需求）：名称、取值、顺序；都不含 0（不变）', () => {
    const of = (f: Parameters<typeof modeOptionsOf>[0]) => modeOptionsOf(f).map((o) => [o.label, o.value])
    expect(of('general')).toEqual([['夏季', 2], ['冬季', 3], ['除湿', 5], ['通风', 4], ['制热除湿', 8], ['自动', 100]])
    expect(of('nine')).toEqual([['夏季', 2], ['冬季', 3], ['制热除湿', 8], ['自动', 100]])
    expect(of('air')).toEqual([['除湿', 5], ['供热', 9], ['加湿', 11], ['通风', 4]])
  })
  it('app_code → 表单：12 是 air，9 是 nine，其余（含 8、缺失）是 general', () => {
    expect([12, '12'].map(formOf)).toEqual(['air', 'air'])
    expect([9, '9'].map(formOf)).toEqual(['nine', 'nine'])
    expect([1, 8, 4, 7, 11, 0, null, undefined, 'x'].map((c) => formOf(c as never))).toEqual(Array(9).fill('general'))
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
  it('app 12：没有房间开关和房间温度，带了就拒；系统开关和它自己的模式照常可下发，发出的房间开关和温度是 -1', () => {
    for (const d of [{ roomTemp: 24 }, { roomSwitch: 1 as const }, { roomSwitch: 0 as const, systemSwitch: 1 as const }]) {
      expect(validateUnified(d, ctx({ appCode: 12 })), JSON.stringify(d)).toMatchObject({ ok: false, errors: [TEXT.roomNotForApp], issues: [{ code: 'ROOM_NOT_FOR_APP' }] })
    }
    const v = validateUnified({ systemSwitch: 0, systemMode: Mode.OPERATION_MODE_DEHUMIDIFY }, ctx({ appCode: 12 }))
    expect(v).toEqual({ ok: true, query: { systemSwitch: 0, systemMode: 5, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH } })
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
    expect(v).toMatchObject({ ok: false, issues: [{ code: 'OFFLINE' }, { code: 'ROOM_NOT_FOR_APP' }] })
    expect(v.ok ? [] : v.errors).toEqual([TEXT.offline, TEXT.roomNotForApp])
    expect(validateUnified({ roomTemp: 24 }, ctx({ online: false, appCode: 0 }))).toMatchObject({ ok: false, issues: [{ code: 'OFFLINE' }, { code: 'TEMP_DISABLED' }] })
  })
})

// 12/8 需求：按 app_code 三套表单（docs/plan-v2.md 4.1）
describe('三套表单', () => {
  const AIR = ctx({ appCode: 12 })
  const NINE = ctx({ appCode: 9 })
  const q = (p: Partial<Record<(typeof UNIFIED_FIELDS)[number], number>>) => ({ systemSwitch: -1, systemMode: 0, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH, ...p })
  const errs = (d: UnifiedDraft, c: UnifiedContext) => { const v = validateUnified(d, c); return v.ok ? [] : v.errors }

  it.each([
    ['general（1）', 1, [2, 3, 5, 4, 8, 100], [9, 11]],
    ['general（8）', 8, [2, 3, 5, 4, 8, 100], [9, 11]],
    ['general（缺失）', 0, [2, 3, 5, 4, 8, 100], [9, 11]],
    ['nine（9）', 9, [2, 3, 8, 100], [5, 4, 9, 11]],
    ['air（12）', 12, [5, 9, 11, 4], [2, 3, 8, 100]],
  ])('%s：自己的模式能发，别的表单的模式被拒（MODE_NOT_FOR_APP）', (_n, appCode, ok, bad) => {
    for (const m of ok) expect(validateUnified({ systemMode: m }, ctx({ appCode })), String(m)).toEqual({ ok: true, query: q({ systemMode: m }) })
    for (const m of bad) expect(validateUnified({ systemMode: m }, ctx({ appCode })), String(m)).toMatchObject({ ok: false, errors: [TEXT.modeNotForApp], issues: [{ code: 'MODE_NOT_FOR_APP' }] })
    // 哪套表单都没有的模式、枚举外的值：BAD_MODE
    for (const m of [6, 10, 12, 15, 1, 7, -1, 101]) expect(validateUnified({ systemMode: m as never }, ctx({ appCode })), String(m)).toMatchObject({ ok: false, issues: [{ code: 'BAD_MODE' }] })
  })
  it('nine（9）：房间开关和房间温度照常可下发', () => {
    expect(validateUnified({ roomSwitch: 1, roomTemp: 24, systemMode: 8 }, NINE)).toEqual({ ok: true, query: q({ roomSwitch: 1, roomTemp: 24, systemMode: 8 }) })
  })
  it.each([1, 8, 9, 4, 0])('app %s 没有新风 5 项：带任何一项都拒（FRESH_NOT_FOR_APP），不悄悄丢掉', (appCode) => {
    for (const d of [{ freshSwitch: 1 }, { freshSwitch: 0 }, { controlType: 1 }, { controlType: 0 }, { controlType: 1, dewPoint: 15 }, { controlType: 0, humiditySet: 50 }, { systemSwitch: 1, freshSwitch: 1 }, { windSpeed: 0 }, { windSpeed: 2 }, { systemSwitch: 1, windSpeed: 1 }] as UnifiedDraft[]) {
      expect(validateUnified(d, ctx({ appCode })), JSON.stringify(d)).toMatchObject({ ok: false, errors: [TEXT.freshNotForApp], issues: [{ code: 'FRESH_NOT_FOR_APP' }] })
    }
  })
  it('air：只改一个新字段就能下发，其余都是 -1（模式 0）', () => {
    expect(validateUnified({ freshSwitch: 1 }, AIR)).toEqual({ ok: true, query: q({ freshDehumidifierSwitch: 1 }) })
    expect(validateUnified({ freshSwitch: 0 }, AIR)).toEqual({ ok: true, query: q({ freshDehumidifierSwitch: 0 }) })
    expect(validateUnified({ controlType: 1 }, AIR)).toEqual({ ok: true, query: q({ controlType: 1 }) })
    expect(validateUnified({ controlType: 0 }, AIR)).toEqual({ ok: true, query: q({ controlType: 0 }) })
    expect(validateUnified({ controlType: 1, dewPoint: 13.5 }, AIR)).toEqual({ ok: true, query: q({ controlType: 1, dewPoint: 13.5 }) })
    expect(validateUnified({ controlType: 0, humiditySet: 45 }, AIR)).toEqual({ ok: true, query: q({ controlType: 0, humiditySet: 45 }) })
    // 风速：0（低）是真实指令，和 1、2 一样进 Query
    for (const w of [0, 1, 2]) expect(validateUnified({ windSpeed: w }, AIR), String(w)).toEqual({ ok: true, query: q({ windSpeed: w }) })
  })
  it('air：新旧字段一起改，全部进 Query；房间开关和温度仍是 -1', () => {
    // 露点控制只在除湿下能选（12/14），所以这里用除湿
    const v = validateUnified({ systemSwitch: 1, systemMode: 5, freshSwitch: 1, controlType: 1, dewPoint: 16, windSpeed: 2 }, AIR)
    expect(v).toEqual({ ok: true, query: { systemSwitch: 1, systemMode: 5, roomSwitch: -1, roomTemp: -1, freshDehumidifierSwitch: 1, controlType: 1, dewPoint: 16, humiditySet: -1, windSpeed: 2 } })
  })
  it('air：设了露点或湿度，控制类型必须是对应的那种（不变、另一种都拒）', () => {
    expect(errs({ dewPoint: 15 }, AIR)).toEqual([TEXT.dewNeedsControl])
    expect(errs({ dewPoint: 15, controlType: 0 }, AIR)).toEqual([TEXT.dewNeedsControl])
    expect(errs({ humiditySet: 50 }, AIR)).toEqual([TEXT.humidityNeedsControl])
    expect(errs({ humiditySet: 50, controlType: 1 }, AIR)).toEqual([TEXT.humidityNeedsControl])
    // 两个都设：控制类型只能是一种，另一个必被拒
    expect(errs({ dewPoint: 15, humiditySet: 50, controlType: 1 }, AIR)).toEqual([TEXT.humidityNeedsControl])
    expect(errs({ dewPoint: 15, humiditySet: 50, controlType: 0 }, AIR)).toEqual([TEXT.dewNeedsControl])
    expect(validateUnified({ dewPoint: 15 }, AIR)).toMatchObject({ issues: [{ code: 'CONTROL_TYPE_REQUIRED' }] })
  })
  it('air：露点 13–18 步长 0.5，湿度 40–60 步长 1；范围外、不在步进上、不是数字都拒', () => {
    for (const v of [13, 13.5, 15, 17.5, 18]) expect(errs({ controlType: 1, dewPoint: v }, AIR), String(v)).toEqual([])
    for (const v of [12.5, 18.5, 0, -1, 15.2, 15.25, NaN, Infinity, '15' as never]) expect(errs({ controlType: 1, dewPoint: v }, AIR), String(v)).toEqual([TEXT.dewRange(UNIFIED_DEW_RANGE)])
    for (const v of [40, 41, 50, 60]) expect(errs({ controlType: 0, humiditySet: v }, AIR), String(v)).toEqual([])
    for (const v of [39, 61, 0, -1, 50.5, NaN, '50' as never]) expect(errs({ controlType: 0, humiditySet: v }, AIR), String(v)).toEqual([TEXT.humidityRange(UNIFIED_HUMIDITY_RANGE)])
    expect(TEXT.dewRange(UNIFIED_DEW_RANGE)).toBe('露点设定须在 13–18 °C 之间、按 0.5 步进')
    expect(TEXT.humidityRange(UNIFIED_HUMIDITY_RANGE)).toBe('湿度设定须在 40–60 %RH 之间、按 1 步进')
  })
  it('air：新风机开关、控制类型只认 0 / 1', () => {
    for (const v of [2, -1, 0.5, '1', null]) {
      expect(errs({ freshSwitch: v as never }, AIR), String(v)).toEqual([TEXT.badSwitch(TEXT.freshSwitch)])
      expect(errs({ controlType: v as never }, AIR), String(v)).toEqual([TEXT.badControlType])
    }
  })
  it('校验不过时不给 Query；全部不变照旧拒', () => {
    expect(validateUnified({ dewPoint: 15 }, AIR)).not.toHaveProperty('query')
    expect(errs({}, AIR)).toEqual([TEXT.noChanges])
    expect(errs({ freshSwitch: undefined, controlType: undefined, dewPoint: undefined, humiditySet: undefined }, AIR)).toEqual([TEXT.noChanges])
  })
  it('确认框（describeQuery）列出新字段：新旧一起改全列出，顺序固定', () => {
    expect(describeQuery(q({ systemSwitch: 1, systemMode: 5, freshDehumidifierSwitch: 0, controlType: 1, dewPoint: 16, windSpeed: 1 }))).toEqual([
      { label: '系统开关', value: '开启' }, { label: '运行模式', value: '除湿' }, { label: '新风机开关', value: '关闭' }, { label: '控制类型', value: '露点控制' }, { label: '露点设定', value: '16.0 °C' }, { label: '风速', value: '高' },
    ])
    // 风速 0（低）也列出来，不当成不变
    expect(describeQuery(q({ windSpeed: 0 }))).toEqual([{ label: '风速', value: '低' }])
    expect(describeQuery(q({ windSpeed: 2 }))).toEqual([{ label: '风速', value: '自动' }])
    expect(describeQuery(q({ controlType: 0, humiditySet: 45 }))).toEqual([{ label: '控制类型', value: '湿度控制' }, { label: '湿度设定', value: '45 %RH' }])
    expect(describeQuery(q({ freshDehumidifierSwitch: 1 }))).toEqual([{ label: '新风机开关', value: '开启' }])
    expect(describeQuery(q({ systemMode: 8 }))).toEqual([{ label: '运行模式', value: '制热除湿' }])
    expect(describeQuery(q({ systemMode: 11 }))).toEqual([{ label: '运行模式', value: '加湿' }])
  })
  it('changedFields / isUnchanged203 认新字段：0（关新风机、湿度控制）算改动', () => {
    expect(UNIFIED_FIELDS).toHaveLength(9)
    expect(UNIFIED_FIELDS).toContain('windSpeed')
    expect(changedFields(q({ windSpeed: 0 }))).toEqual(['windSpeed'])
    expect(changedFields(q({ freshDehumidifierSwitch: 0 }))).toEqual(['freshDehumidifierSwitch'])
    expect(changedFields(q({ controlType: 0 }))).toEqual(['controlType'])
    expect(changedFields(q({ systemSwitch: 1, controlType: 1, dewPoint: 15 }))).toEqual(['systemSwitch', 'controlType', 'dewPoint'])
    expect(changedFields(q({ controlType: 0, humiditySet: 40 }))).toEqual(['controlType', 'humiditySet'])
    for (const k of ['freshDehumidifierSwitch', 'controlType', 'dewPoint', 'humiditySet', 'windSpeed'] as const) {
      expect(isUnchanged203(k, 0), k).toBe(false)
      expect(isUnchanged203(k, -1), k).toBe(true)
    }
    expect(changedFields(q({}))).toEqual([])
  })
  it('air：风速只认 0 / 1 / 2（BAD_WIND_SPEED）', () => {
    for (const w of [0, 1, 2]) expect(errs({ windSpeed: w }, AIR), String(w)).toEqual([])
    for (const w of [3, -1, 0.5, NaN, '1', null]) {
      expect(validateUnified({ windSpeed: w as never }, AIR), String(w)).toMatchObject({ ok: false, errors: [TEXT.badWindSpeed], issues: [{ code: 'BAD_WIND_SPEED' }] })
    }
  })
  // 12/14 需求：控制类型跟着运行模式。除湿两种都行；供热、加湿只有湿度控制；通风不能选；模式不变不限制
  it.each([
    ['除湿', 5, [1, 0], []],
    ['供热', 9, [0], [1]],
    ['加湿', 11, [0], [1]],
    ['通风', 4, [], [1, 0]],
    ['不变', 0, [1, 0], []],
  ] as const)('air：运行模式%s（%s）下控制类型 %j 能发，%j 被拒（CONTROL_TYPE_NOT_FOR_MODE）', (label, mode, ok, bad) => {
    for (const c of ok) expect(validateUnified({ systemMode: mode, controlType: c }, AIR), String(c)).toEqual({ ok: true, query: q({ systemMode: mode, controlType: c }) })
    for (const c of bad) {
      expect(validateUnified({ systemMode: mode, controlType: c }, AIR), String(c)).toMatchObject({ ok: false, errors: [TEXT.controlTypeNotForMode(label)], issues: [{ code: 'CONTROL_TYPE_NOT_FOR_MODE' }] })
    }
  })
  it('air：带露点 / 湿度时同样按模式查控制类型（供热 + 露点控制 + 露点拒；供热 + 湿度控制 + 湿度能发）', () => {
    expect(validateUnified({ systemMode: 9, controlType: 1, dewPoint: 15 }, AIR)).toMatchObject({ ok: false, issues: [{ code: 'CONTROL_TYPE_NOT_FOR_MODE' }] })
    expect(validateUnified({ systemMode: 4, controlType: 0, humiditySet: 50 }, AIR)).toMatchObject({ ok: false, issues: [{ code: 'CONTROL_TYPE_NOT_FOR_MODE' }] })
    expect(validateUnified({ systemMode: 9, controlType: 0, humiditySet: 50 }, AIR)).toEqual({ ok: true, query: q({ systemMode: 9, controlType: 0, humiditySet: 50 }) })
    // 通风只是不能选控制类型，其他新风项照常
    expect(validateUnified({ systemMode: 4, freshSwitch: 1, windSpeed: 1 }, AIR)).toEqual({ ok: true, query: q({ systemMode: 4, freshDehumidifierSwitch: 1, windSpeed: 1 }) })
  })
  it('checkSetValue / clampSetValue', () => {
    expect([13, 15.5, 18].every((v) => checkSetValue(v, UNIFIED_DEW_RANGE))).toBe(true)
    expect([12.9, 18.1, 15.3, NaN, '15'].some((v) => checkSetValue(v, UNIFIED_DEW_RANGE))).toBe(false)
    expect([12, 13.2, 13.3, 18.4, 99, NaN].map((v) => clampSetValue(v, UNIFIED_DEW_RANGE))).toEqual([13, 13, 13.5, 18, 18, 13])
    expect([39, 40.4, 59.6, 61].map((v) => clampSetValue(v, UNIFIED_HUMIDITY_RANGE))).toEqual([40, 40, 60, 60])
  })
})

// 规则层、发送前、发送边界共用的取值规则（src/api/values.ts）
describe('checkUnifiedValues', () => {
  const q = (p: Record<string, number> = {}) => ({ systemSwitch: -1, systemMode: 0, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH, ...p })
  it('合规的指令', () => {
    for (const x of [q({ roomSwitch: 1, roomTemp: 24, systemMode: 2 }), q({ freshDehumidifierSwitch: 0 }), q({ controlType: 1, dewPoint: 13 }), q({ controlType: 0, humiditySet: 60, systemMode: 11 }), q({ systemMode: 9 })]) expect(checkUnifiedValues(x), JSON.stringify(x)).toBeNull()
  })
  it('不知道应用类型时也拒：取值不对、联动不对、两类设置混在一起、模式和设置不属于同一套表单', () => {
    for (const x of [
      q({ freshDehumidifierSwitch: 2 }), q({ controlType: 2 }), q({ controlType: 1, dewPoint: 12.5 }), q({ controlType: 1, dewPoint: 15.2 }), q({ controlType: 0, humiditySet: 61 }), q({ controlType: 0, humiditySet: 50.5 }),
      q({ dewPoint: 15 }), q({ dewPoint: 15, controlType: 0 }), q({ humiditySet: 50 }), q({ humiditySet: 50, controlType: 1 }),
      q({ dewPoint: 0, humiditySet: 0, controlType: 0, freshDehumidifierSwitch: 0 }),
      q({ roomSwitch: 1, freshDehumidifierSwitch: 1 }), q({ roomTemp: 24, controlType: 1 }),
      q({ freshDehumidifierSwitch: 1, systemMode: 2 }), q({ controlType: 1, systemMode: 100 }), q({ roomSwitch: 1, systemMode: 9 }), q({ roomTemp: 24, systemMode: 11 }),
      q({ dewPoint: NaN }),
    ]) expect(checkUnifiedValues(x), JSON.stringify(x)).toEqual(expect.any(String))
  })
  it('知道应用类型时按表单再查一遍', () => {
    expect(checkUnifiedValues(q({ roomSwitch: 1 }), 'air')).toMatch(/没有房间开关/)
    expect(checkUnifiedValues(q({ freshDehumidifierSwitch: 1 }), 'general')).toMatch(/没有新风机开关/)
    expect(checkUnifiedValues(q({ freshDehumidifierSwitch: 1 }), 'nine')).toMatch(/没有新风机开关/)
    expect(checkUnifiedValues(q({ systemMode: 9 }), 'general')).toMatch(/运行模式 9/)
    expect(checkUnifiedValues(q({ systemMode: 5 }), 'nine')).toMatch(/运行模式 5/)
    expect(checkUnifiedValues(q({ systemMode: 2 }), 'air')).toMatch(/运行模式 2/)
    expect(checkUnifiedValues(q({ systemMode: 5, freshDehumidifierSwitch: 1 }), 'air')).toBeNull()
    expect(checkUnifiedValues(q({ systemMode: 8, roomTemp: 24 }), 'nine')).toBeNull()
    // 风速只属于 air 表单
    for (const w of [0, 1, 2]) {
      expect(checkUnifiedValues(q({ windSpeed: w }), 'air'), String(w)).toBeNull()
      for (const f of ['general', 'nine'] as const) expect(checkUnifiedValues(q({ windSpeed: w }), f), `${f} ${w}`).toMatch(/风速/)
    }
  })
  it('风速：-1 / 0 / 1 / 2 合规；3、0.5、-2、不是数字都拒', () => {
    for (const w of [-1, 0, 1, 2]) expect(checkUnifiedValues(q({ windSpeed: w })), String(w)).toBeNull()
    for (const w of [3, 0.5, -2, 1.5, 100]) expect(checkUnifiedValues(q({ windSpeed: w })), String(w)).toMatch(/风速取值无效/)
    for (const w of [NaN, Infinity]) expect(checkUnifiedValues(q({ windSpeed: w })), String(w)).toMatch(/windSpeed 不是数字/)
    // 风速算新风设置：和房间开关 / 温度不能在同一份指令里，模式只能是 air 的
    expect(checkUnifiedValues(q({ windSpeed: 0, roomSwitch: 1 }))).toEqual(expect.any(String))
    expect(checkUnifiedValues(q({ windSpeed: 1, systemMode: 2 }))).toEqual(expect.any(String))
  })
  it.each([
    [5, [1, 0], []],
    [9, [0], [1]],
    [11, [0], [1]],
    [4, [], [1, 0]],
    [0, [1, 0], []],
  ] as const)('运行模式 %s 和控制类型（12/14）：%j 合规，%j 拒（不知道应用类型、按 air 表单都一样）', (mode, ok, bad) => {
    for (const form of [undefined, 'air'] as const) {
      for (const c of ok) expect(checkUnifiedValues(q({ systemMode: mode, controlType: c }), form), `${form} ${c}`).toBeNull()
      for (const c of bad) expect(checkUnifiedValues(q({ systemMode: mode, controlType: c }), form), `${form} ${c}`).toMatch(/下不能选控制类型/)
    }
    // 控制类型不变（-1）任何模式都行
    expect(checkUnifiedValues(q({ systemMode: mode }), 'air')).toBeNull()
  })
})
