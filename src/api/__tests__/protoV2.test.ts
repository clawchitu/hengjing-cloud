// 12/8 新版 ctrlcb.proto：203 的新风字段（#5–#8，12/14 起加上风速 #9）每次都显式 -1；200 / 210 的 SetData「缺失」和「0」分得开；旧格式回包按读取失败处理。
// 期望的字节都手工写出或逐字段扫描，不靠同一份 schema 自己编、自己解。
import { fromBinary } from '@bufbuild/protobuf'
import { base64Decode, base64Encode, BinaryReader, BinaryWriter, WireType } from '@bufbuild/protobuf/wire'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sameRaw210 } from '@/features/freshAir/edit'
import { toSettingsView } from '@/features/freshAir/model'
import { realFreshAirSource } from '@/features/freshAir/source'
import { ID_240829001, ID_260911001, R210_260911001_OLD } from '@/features/freshAir/__tests__/fixtures'
import { toRoomViews } from '@/features/thermostat/model'
import { setCurrentUserId } from '../auth'
import { setConfig } from '../config'
import { buildUnifiedCtrlSet, callCtrl, CTRL, decodeReply, encodeMessage, sendUnifiedCtrls, writeCtrl, type CtrlReply } from '../ctrl'
import * as pb from '../gen/ctrl200_pb.js'
import { FRESH_203, WRITE_QUERY_SCHEMAS, type WriteOp } from '../guard'
import { __resetHttpForTests, requestWrite } from '../http'
import { setDataValue } from '../setData'
import { clearTokens, writeTokens } from '../tokens'
import { matchRoomSet } from '../writeLockVerify'
import { fakeBackend, json } from './helpers'
import { LIVE_200_240829001, LIVE_210_240829001, LIVE_210_260911001 } from './live1208'
import { oldReply200 } from './oldWire'
import { KEEP_FRESH } from './setDataFixtures'

const P1 = { id: '66cfd7959fb60d63c917fd0a', code: '240829001' }
const R200 = `/ctrl/${CTRL[200].route}`
const R203 = `/ctrl/${CTRL[203].route}`
const BATCH = '/ctrl/unified-ctrls-send'

beforeEach(() => {
  __resetHttpForTests(); clearTokens()
  writeTokens({ accessToken: `h.${btoa(JSON.stringify({ sub: 'u1' }))}.s`, refreshToken: 'R1', expiresAt: Date.now() + 3600_000 })
  setCurrentUserId('u1')
  setConfig({ apiBase: '/api', apiEnv: 'test' })
})
afterEach(() => { vi.unstubAllGlobals(); setConfig(null) })

/** 线上字节里 #5–#9 的 [字段号, 线上类型, 值] */
function freshOnWire(b64: string) {
  const r = new BinaryReader(base64Decode(b64))
  const out: Array<[number, WireType, number]> = []
  while (r.pos < r.len) {
    const [no, wt] = r.tag()
    if (no < 5) r.skip(wt, no)
    else out.push([no, wt, wt === WireType.Varint ? r.int32() : r.float()])
  }
  return out
}
const ALL_MINUS_1 = [[5, WireType.Varint, -1], [6, WireType.Varint, -1], [7, WireType.Bit32, -1], [8, WireType.Bit32, -1], [9, WireType.Varint, -1]]

describe('203：新风 5 个字段（#5–#9）每次都显式 -1', () => {
  const be203 = () => fakeBackend({ [R203]: () => json({ body: encodeMessage(CTRL[203].reply, { success: true }) }), [BATCH]: () => json({ batch_id: 'b1' }) })
  const changes: Array<Parameters<typeof buildUnifiedCtrlSet>[0]> = [{ roomSwitch: 1 }, { roomSwitch: 0 }, { systemSwitch: 0 }, { systemMode: 4 }, { roomTemp: 24.5 }]

  it.each(changes)('实际发出的字节（单项目 203 与 unified-ctrls-send）：%j', async (c) => {
    const be = be203()
    await writeCtrl(203, P1, buildUnifiedCtrlSet(c))
    await sendUnifiedCtrls([P1], buildUnifiedCtrlSet(c))
    expect(be.calls).toHaveLength(2)
    for (const call of be.calls) expect(freshOnWire((call.body as { body: string }).body)).toEqual(ALL_MINUS_1)
  })

  it('所有用 UnifiedCtrlSetQuery 的写接口就是这两个（新增第三个时失败，提醒把它也加进发送边界的检查）', () => {
    expect((Object.keys(WRITE_QUERY_SCHEMAS) as WriteOp[]).filter((op) => WRITE_QUERY_SCHEMAS[op] === pb.UnifiedCtrlSetQuerySchema)).toEqual(['ctrl-203', 'unified-ctrls-send'])
  })

  const full = { systemSwitch: -1, systemMode: 0, roomSwitch: 1, roomTemp: -1, ...KEEP_FRESH }
  // 单项目 203 没有界面改新风 5 项：只认 -1。批量统一控制（12 的表单可以改）：按 checkUnifiedValues 查这份指令本身，
  // 这里的指令带着房间开关，新风 5 项只要不是 -1 就和它冲突或取值不对，所以同样全部拒发（原因的说法不同）
  for (const op of ['ctrl-203', 'unified-ctrls-send'] as const) {
    it(`${op} 发送边界：带房间开关的指令，旧前端的 body（5 个都没带）、12/8 前端的 body（只缺 #9）、漏带任意一个、值不是 -1，都拒发`, async () => {
      const be = be203()
      // 11/25 的 body（#5–#9 都没带）；12/8 的 body（带 #5–#8 的 -1，没有风速 #9）
      const bodies = ['CP///////////wEYASUAAIC/', 'CP///////////wEYASUAAIC/KP///////////wEw////////////AT0AAIC/RQAAgL8=']
      for (const k of FRESH_203) {
        bodies.push(encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...full, [k]: undefined }))
        for (const v of [0, 1, 14]) bodies.push(encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...full, [k]: v }))
      }
      for (const body of bodies) await expect(requestWrite(op, [P1], { body }), body).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(op === 'ctrl-203' ? /必须显式传 -1，未下发/ : /未下发$/) })
      expect(be.calls).toHaveLength(0)
      await requestWrite(op, [P1], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, full) })
      expect(be.calls).toHaveLength(1)
    })
  }

  const none = { systemSwitch: -1, systemMode: 0, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH }
  const A12 = { id: P1.id, code: P1.code, programCode: 12 }
  it('unified-ctrls-send 发送边界：新风 5 项只对 app_code 12 的项目放开；其他类型、没给应用类型、单项目 203，同样的 body 一律拒发', async () => {
    const be = be203()
    const ok = [
      { freshDehumidifierSwitch: 1 }, { freshDehumidifierSwitch: 0 }, { controlType: 1 }, { controlType: 0 }, { controlType: 1, dewPoint: 13.5 }, { controlType: 0, humiditySet: 45 },
      { systemMode: 5, controlType: 1, dewPoint: 18, freshDehumidifierSwitch: 1, systemSwitch: 1 },
      { windSpeed: 0 }, { windSpeed: 1 }, { windSpeed: 2 }, { systemMode: 9, controlType: 0, humiditySet: 50, windSpeed: 2 },
    ]
    for (const c of ok) {
      const body = encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, ...c })
      await requestWrite('unified-ctrls-send', [A12], { body })
      await requestWrite('unified-ctrls-send', [{ ...A12, programCode: '12' }], { body })
      const only = { kind: 'write_blocked', message: expect.stringMatching(/必须显式传 -1，未下发/) }
      for (const code of [1, 8, 9, 4, 0, undefined, null, 'abc', '1']) await expect(requestWrite('unified-ctrls-send', [{ ...A12, programCode: code }], { body }), JSON.stringify([code, c])).rejects.toMatchObject(only)
      await expect(requestWrite('unified-ctrls-send', [P1], { body }), JSON.stringify(c)).rejects.toMatchObject(only)
      await expect(requestWrite('ctrl-203', [P1], { body }), JSON.stringify(c)).rejects.toMatchObject(only)
      await expect(requestWrite('ctrl-203', [A12], { body }), JSON.stringify(c)).rejects.toMatchObject(only)
    }
    expect(be.callsTo(BATCH)).toHaveLength(ok.length * 2)
    be.calls.length = 0
    // 目标项目不是同一套表单：发送边界自己也拦（不靠 sendUnifiedCtrls）
    const plain = encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, systemSwitch: 1 })
    await expect(requestWrite('unified-ctrls-send', [A12, { id: '6aa3a0ade8f3372b86b15b05', code: '260911001', programCode: 1 }], { body: plain })).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/应用类型不同/) })
    expect(be.calls).toHaveLength(0)
    // 12 的项目带房间开关、别的表单的模式：拒发
    for (const c of [{ roomSwitch: 1 }, { roomTemp: 24 }, { systemMode: 2 }, { systemMode: 100 }]) {
      await expect(requestWrite('unified-ctrls-send', [A12], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, ...c }) }), JSON.stringify(c)).rejects.toMatchObject({ kind: 'write_blocked' })
    }
    expect(be.calls).toHaveLength(0)
    expect(be.callsTo(R203)).toHaveLength(0)
  })
  it('unified-ctrls-send 发送边界（app_code 12 的项目）：取值不对、露点 / 湿度没带对应的控制类型、和房间设置混在一起、模式不属于这套表单，都拒发', async () => {
    const be = be203()
    for (const c of [
      { freshDehumidifierSwitch: 2 }, { controlType: 2 }, { controlType: 1, dewPoint: 12.5 }, { controlType: 1, dewPoint: 18.5 }, { controlType: 1, dewPoint: 15.2 }, { controlType: 0, humiditySet: 39 }, { controlType: 0, humiditySet: 61 }, { controlType: 0, humiditySet: 50.5 },
      { dewPoint: 15 }, { controlType: 0, dewPoint: 15 }, { humiditySet: 50 }, { controlType: 1, humiditySet: 50 }, { controlType: 1, dewPoint: 15, humiditySet: 50 },
      { roomSwitch: 1, freshDehumidifierSwitch: 1 }, { roomTemp: 24, controlType: 1 },
      { systemMode: 2, freshDehumidifierSwitch: 1 }, { systemMode: 100, controlType: 0 }, { systemMode: 9, roomSwitch: 1 }, { systemMode: 11, roomTemp: 24 },
      // 风速（12/14）：只认 0 / 1 / 2；和房间设置、别的表单的模式混在一起也拒
      { windSpeed: 3 }, { windSpeed: -2 }, { windSpeed: 100 }, { windSpeed: 1, roomSwitch: 1 }, { windSpeed: 0, systemMode: 2 },
      // 运行模式和控制类型（12/14）：供热、加湿只有湿度控制，通风不能选
      { systemMode: 9, controlType: 1 }, { systemMode: 11, controlType: 1, dewPoint: 15 }, { systemMode: 4, controlType: 0 }, { systemMode: 4, controlType: 1 },
      // 旧前端的 body：5 个都没带，解出来全是 0（露点 0、湿度 0 不在范围里）
      { freshDehumidifierSwitch: undefined, controlType: undefined, dewPoint: undefined, humiditySet: undefined, windSpeed: undefined },
      // 12/8 前端的 body：带了 #5–#8，没有风速 #9（解出来是 0 = 低）
      { controlType: 0, humiditySet: 50, windSpeed: undefined }, { freshDehumidifierSwitch: 1, windSpeed: undefined },
    ]) {
      await expect(requestWrite('unified-ctrls-send', [A12], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, ...c }) }), JSON.stringify(c)).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/未下发$/) })
    }
    expect(be.calls).toHaveLength(0)
  })

  it('发送边界按字节查新风 5 项都写出来了：直接调 requestWrite、漏带新风机开关 / 控制类型 / 风速（解出来是 0）的 body 不发；明确的 0 能发（第 1 轮评审）', async () => {
    const be = be203()
    // 评审给的复现：只想开系统，漏了 #5、#6（露点、湿度是 -1）
    const leaked = 'CAEY////////////ASUAAIC/PQAAgL9FAACAvw=='
    expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, leaked)).toMatchObject({ systemSwitch: 1, freshDehumidifierSwitch: 0, controlType: 0, dewPoint: -1, humiditySet: -1 })
    const miss = { kind: 'write_blocked', message: expect.stringMatching(/没有写进请求体/) }
    await expect(requestWrite('unified-ctrls-send', [A12], { body: leaked })).rejects.toMatchObject(miss)
    // 手工拼：逐个漏掉 #5、#6、#9（其余 -1），以及把 #5、#9 写两遍
    const w = (fields: Array<[number, number]>) => {
      const b = new BinaryWriter()
      b.tag(1, WireType.Varint).int32(1).tag(3, WireType.Varint).int32(-1).tag(4, WireType.Bit32).float(-1)
      for (const [no, v] of fields) no <= 6 || no === 9 ? b.tag(no, WireType.Varint).int32(v) : b.tag(no, WireType.Bit32).float(v)
      return base64Encode(b.finish())
    }
    // 重复的字段（后一个会覆盖前一个）：不发
    await expect(requestWrite('unified-ctrls-send', [A12], { body: w([[5, -1], [5, 0], [6, -1], [7, -1], [8, -1], [9, -1]]) })).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/无法按 proto 解码/) })
    await expect(requestWrite('unified-ctrls-send', [A12], { body: w([[5, -1], [6, -1], [7, -1], [8, -1], [9, -1], [9, 0]]) })).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/无法按 proto 解码/) })
    for (const fs of [
      [[6, -1], [7, -1], [8, -1], [9, -1]], [[5, -1], [7, -1], [8, -1], [9, -1]], [[5, 1], [7, -1], [8, -1], [9, -1]], [[6, 1], [7, -1], [8, -1], [9, -1]], [[5, -1], [6, -1], [8, -1], [9, -1]], [[5, -1], [6, -1], [7, -1], [9, -1]],
      // 12/8 前端的 body：#5–#8 都有，没有风速 #9（解出来是 0 = 低，不能当成用户选了低）
      [[5, -1], [6, -1], [7, -1], [8, -1]], [[5, 1], [6, -1], [7, -1], [8, -1]], [[5, -1], [6, 0], [7, -1], [8, 45]],
    ] as Array<Array<[number, number]>>) {
      await expect(requestWrite('unified-ctrls-send', [A12], { body: w(fs) }), JSON.stringify(fs)).rejects.toMatchObject(miss)
      await expect(requestWrite('unified-ctrls-send', [P1], { body: w(fs) }), JSON.stringify(fs)).rejects.toMatchObject({ kind: 'write_blocked' })
    }
    expect(be.calls).toHaveLength(0)
    // 五个都写了：-1 能发；明确写出的 0（关新风机、湿度控制、低风速）能发
    await requestWrite('unified-ctrls-send', [A12], { body: w([[5, -1], [6, -1], [7, -1], [8, -1], [9, -1]]) })
    await requestWrite('unified-ctrls-send', [A12], { body: w([[5, 0], [6, 0], [7, -1], [8, -1], [9, 0]]) })
    await requestWrite('unified-ctrls-send', [A12], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, freshDehumidifierSwitch: 0, controlType: 0, windSpeed: 0 }) })
    expect(be.callsTo(BATCH)).toHaveLength(3)
    expect(be.callsTo(BATCH).map((c) => decodeReply(pb.UnifiedCtrlSetQuerySchema, (c.body as { body: string }).body)).slice(1)).toEqual([expect.objectContaining({ freshDehumidifierSwitch: 0, controlType: 0, windSpeed: 0 }), expect.objectContaining({ freshDehumidifierSwitch: 0, controlType: 0, windSpeed: 0 })])
  })
  it('发送边界逐字段核对线上类型、未知字段、分组：线上类型不对的字段本地能解出值、规范的解码器会当成没带，一律不发（第 2 轮评审）', async () => {
    const be = be203()
    const blocked = { kind: 'write_blocked', message: expect.stringMatching(/无法按 proto 解码/) }
    const hex = (h: string) => base64Encode(Uint8Array.from(h.split(' ').map((x) => parseInt(x, 16))))
    const M1 = 'ff ff ff ff ff ff ff ff ff 01'   // varint -1
    const F1 = '00 00 80 bf'                     // float -1
    const head = `08 01 18 ${M1} 25 ${F1}`       // #1 = 1、#3 = -1、#4 = -1
    const tail = `3d ${F1} 45 ${F1} 48 ${M1}`    // #7 = -1、#8 = -1、#9 = -1
    const bodies: Array<[string, string]> = [
      // 评审给的两个复现
      ['Codex：#5、#6 用长度分隔写（2a 00、32 00）', 'CAEY////////////ASUAAIC/PQAAgL9FAACAvyoAMgA='],
      ['Codex：顶层 end-group', 'CAEY////////////ASUAAIC/PQAAgL9FAACAvywAMAA='],
      ['Opus：#5 用 fixed64 写', hex(`08 ${M1} 18 ${M1} 25 ${F1} 29 ff ff ff ff 0f 7a 01 00 30 ${M1} ${tail}`)],
      ['#6 用 fixed64 写', hex(`${head} 28 ${M1} 31 ff ff ff ff 0f 7a 01 00 ${tail}`)],
      ['#5 用 fixed32 写', hex(`${head} 2d 00 00 00 00 30 ${M1} ${tail}`)],
      ['#7 用 varint 写', hex(`${head} 28 ${M1} 30 ${M1} 38 01 45 ${F1} 48 ${M1}`)],
      ['#9 用 fixed32 写', hex(`${head} 28 ${M1} 30 ${M1} 3d ${F1} 45 ${F1} 4d 00 00 00 00`)],
      ['#9 用长度分隔写', hex(`${head} 28 ${M1} 30 ${M1} 3d ${F1} 45 ${F1} 4a 00`)],
      ['#1 用 fixed64 写', hex(`09 ff ff ff ff 0f 7a 01 00 18 ${M1} 25 ${F1} 28 ${M1} 30 ${M1} ${tail}`)],
      ['#5 用 start-group 写', hex(`${head} 2b 2c 30 ${M1} ${tail}`)],
      ['多一个 proto 里没有的字段 #15', hex(`${head} 28 ${M1} 30 ${M1} ${tail} 78 01`)],
      ['截断', hex(`${head} 28 ${M1} 30 ${M1} 3d 00 00`)],
      ['末尾多一个线上类型不对的 #1', hex(`${head} 28 ${M1} 30 ${M1} ${tail} 0a 7f`)],
    ]
    for (const [name, body] of bodies) {
      expect(base64Encode(base64Decode(body)), name).toBe(body)
      await expect(requestWrite('unified-ctrls-send', [A12], { body }), name).rejects.toMatchObject(blocked)
      await expect(requestWrite('unified-ctrls-send', [P1], { body }), name).rejects.toMatchObject(blocked)
      await expect(requestWrite('ctrl-203', [P1], { body }), name).rejects.toMatchObject(blocked)
    }
    expect(be.calls).toHaveLength(0)
    // 同样的字段按正确的线上类型写、顺序打乱：能发
    await requestWrite('unified-ctrls-send', [A12], { body: hex(`${tail} 30 ${M1} 28 ${M1} ${head}`) })
    expect(be.callsTo(BATCH)).toHaveLength(1)
  })
  it('单项目 203 的发送边界按通用表单查：供热 9、加湿 11 不发（没有界面用它，第 1 轮评审建议）', async () => {
    const be = be203()
    for (const m of [9, 11]) await expect(requestWrite('ctrl-203', [P1], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, systemMode: m }) }), String(m)).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/运行模式/) })
    expect(be.calls).toHaveLength(0)
    await requestWrite('ctrl-203', [P1], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, systemMode: 8 }) })
    expect(be.callsTo(R203)).toHaveLength(1)
  })

  describe('sendUnifiedCtrls：按目标项目的应用类型查（12/8 三套表单）', () => {
    const G = { ...P1, programCode: 1 }
    // 写防护只放行两个测试项目：9 的用例借 240829001 的 id / code，只改应用类型
    const N = { ...P1, programCode: 9 }
    const A = { id: '66cfd7959fb60d63c917fd0c', code: '260911001', programCode: 12 }
    const blocked = (re: RegExp) => ({ kind: 'write_blocked', message: expect.stringMatching(re) })
    it('12：新风 5 项能发，后端解出来就是给的值；房间开关和温度是 -1；关新风机、湿度控制、低风速的 0 显式写进字节（tag + 0）', async () => {
      const be = be203()
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ freshDehumidifierSwitch: 0, controlType: 0, humiditySet: 45, systemMode: 11 }))
      const body = (be.callsTo(BATCH)[0].body as { body: string }).body
      expect(freshOnWire(body)).toEqual([[7, WireType.Bit32, -1], [8, WireType.Bit32, 45], [9, WireType.Varint, -1], [5, WireType.Varint, 0], [6, WireType.Varint, 0]])
      expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, body)).toEqual({ systemSwitch: -1, systemMode: 11, roomSwitch: -1, roomTemp: -1, freshDehumidifierSwitch: 0, controlType: 0, dewPoint: -1, humiditySet: 45, windSpeed: -1 })
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ controlType: 1, dewPoint: 13.5 }))
      expect(freshOnWire((be.callsTo(BATCH)[1].body as { body: string }).body)).toEqual([[5, WireType.Varint, -1], [6, WireType.Varint, 1], [7, WireType.Bit32, 13.5], [8, WireType.Bit32, -1], [9, WireType.Varint, -1]])
      // 风速：低（0）显式写成 48 00（在末尾），高 / 自动照常按字段顺序写
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ windSpeed: 0 }))
      const low = (be.callsTo(BATCH)[2].body as { body: string }).body
      expect(freshOnWire(low)).toEqual([[5, WireType.Varint, -1], [6, WireType.Varint, -1], [7, WireType.Bit32, -1], [8, WireType.Bit32, -1], [9, WireType.Varint, 0]])
      expect([...base64Decode(low)].slice(-2)).toEqual([0x48, 0x00])
      expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, low)).toEqual({ systemSwitch: -1, systemMode: 0, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH, windSpeed: 0 })
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ windSpeed: 2, systemMode: 4 }))
      expect(freshOnWire((be.callsTo(BATCH)[3].body as { body: string }).body)).toEqual([[5, WireType.Varint, -1], [6, WireType.Varint, -1], [7, WireType.Bit32, -1], [8, WireType.Bit32, -1], [9, WireType.Varint, 2]])
      expect(be.callsTo(BATCH)).toHaveLength(4)
    })
    it.each([
      [5, [1, 0], []],
      [9, [0], [1]],
      [11, [0], [1]],
      [4, [], [1, 0]],
      [0, [1, 0], []],
    ] as const)('12：运行模式 %s 下控制类型 %j 能发、%j 不发（12/14，sendUnifiedCtrls 和直接调 requestWrite 都一样）', async (mode, ok, bad) => {
      const be = be203()
      for (const c of bad) {
        await expect(sendUnifiedCtrls([A], buildUnifiedCtrlSet({ systemMode: mode, controlType: c })), String(c)).rejects.toMatchObject(blocked(/下不能选控制类型.*未下发$/))
        await expect(requestWrite('unified-ctrls-send', [A], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...none, systemMode: mode, controlType: c }) }), String(c)).rejects.toMatchObject(blocked(/下不能选控制类型.*未下发$/))
      }
      expect(be.calls).toHaveLength(0)
      for (const c of ok) await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ systemMode: mode, controlType: c }))
      expect(be.callsTo(BATCH).map((x) => (decodeReply(pb.UnifiedCtrlSetQuerySchema, (x.body as { body: string }).body) as { controlType: number }).controlType)).toEqual([...ok])
    })
    it('风速不是 0 / 1 / 2（3、0.5、-2）：不发', async () => {
      const be = be203()
      for (const v of [3, 0.5, -2]) await expect(sendUnifiedCtrls([A], buildUnifiedCtrlSet({ windSpeed: v })), String(v)).rejects.toMatchObject({ kind: expect.stringMatching(/bad_request|write_blocked/) })
      expect(be.calls).toHaveLength(0)
    })
    it('12：房间开关、房间温度、别的表单的模式不发', async () => {
      const be = be203()
      for (const c of [{ roomSwitch: 1 }, { roomSwitch: 0 }, { roomTemp: 24 }, { systemMode: 2 }, { systemMode: 3 }, { systemMode: 8 }, { systemMode: 100 }] as const) {
        await expect(sendUnifiedCtrls([A], buildUnifiedCtrlSet(c)), JSON.stringify(c)).rejects.toMatchObject(blocked(/未下发$/))
      }
      expect(be.calls).toHaveLength(0)
    })
    it('1 / 9 / 没给应用类型：新风 5 项不发；9 的模式只有 2、3、8、100', async () => {
      const be = be203()
      for (const p of [G, N, P1]) for (const c of [{ freshDehumidifierSwitch: 1 }, { controlType: 1 }, { controlType: 1, dewPoint: 15 }, { controlType: 0, humiditySet: 50 }, { systemMode: 9 }, { systemMode: 11 }, { windSpeed: 0 }, { windSpeed: 1 }, { windSpeed: 2 }] as const) {
        await expect(sendUnifiedCtrls([p], buildUnifiedCtrlSet(c)), JSON.stringify([p.code, c])).rejects.toMatchObject(blocked(/未下发$/))
      }
      for (const m of [5, 4]) await expect(sendUnifiedCtrls([N], buildUnifiedCtrlSet({ systemMode: m })), String(m)).rejects.toMatchObject(blocked(/运行模式/))
      expect(be.calls).toHaveLength(0)
      for (const m of [2, 3, 8, 100]) await sendUnifiedCtrls([N], buildUnifiedCtrlSet({ systemMode: m, roomSwitch: 1 }))
      for (const m of [2, 3, 5, 4, 8, 100]) await sendUnifiedCtrls([G], buildUnifiedCtrlSet({ systemMode: m, roomTemp: 24 }))
      expect(be.callsTo(BATCH)).toHaveLength(10)
    })
    it('目标项目不是同一套表单：不发（只改系统开关也不行）', async () => {
      const be = be203()
      for (const ps of [[G, A], [N, A], [G, N], [P1, A]]) await expect(sendUnifiedCtrls(ps, buildUnifiedCtrlSet({ systemSwitch: 1 }))).rejects.toMatchObject(blocked(/应用类型不同/))
      expect(be.calls).toHaveLength(0)
      await sendUnifiedCtrls([G, P1, { ...N, programCode: 8 }], buildUnifiedCtrlSet({ systemSwitch: 1 }))
      expect(be.callsTo(BATCH)).toHaveLength(1)
    })
    it('新字段的隐式 0 拦截：手写的指令里新风机开关 / 控制类型 / 风速是 0（不是 build 明确给的）→ 不发', async () => {
      const be = be203()
      for (const k of ['freshDehumidifierSwitch', 'controlType', 'windSpeed'] as const) {
        await expect(sendUnifiedCtrls([A], { ...none, [k]: 0 } as never), k).rejects.toMatchObject({ kind: expect.stringMatching(/bad_request|write_blocked/) })
      }
      expect(be.calls).toHaveLength(0)
      // 明确给的 0 能发
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ freshDehumidifierSwitch: 0 }))
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ controlType: 0 }))
      await sendUnifiedCtrls([A], buildUnifiedCtrlSet({ windSpeed: 0 }))
      expect(be.callsTo(BATCH)).toHaveLength(3)
    })
  })

  it('写入口：手写的消息漏字段、绕过类型给 build 传新风改动，都不发', async () => {
    const be = be203()
    const { humiditySet: _h, ...missing } = full
    for (const q of [missing as never, buildUnifiedCtrlSet({ roomSwitch: 1, freshDehumidifierSwitch: 0 } as never), buildUnifiedCtrlSet({ roomSwitch: 1, freshDehumidifierSwitch: 1 } as never)]) {
      await expect(writeCtrl(203, P1, q)).rejects.toMatchObject({ kind: expect.stringMatching(/bad_request|write_blocked/) })
      await expect(sendUnifiedCtrls([P1], q)).rejects.toMatchObject({ kind: expect.stringMatching(/bad_request|write_blocked/) })
    }
    expect(be.calls).toHaveLength(0)
  })
})

describe('SetData：整个缺失 ≠ 0', () => {
  /** 一个在线房间，#6 set_temp / #8 wind_speed 的 SetData 内容由参数给（null = 整个不带） */
  const room = (setData: Uint8Array | null) => {
    const w = new BinaryWriter().tag(1, WireType.LengthDelimited).fork().tag(1, WireType.Varint).int64(7)
    if (setData) w.tag(6, WireType.LengthDelimited).bytes(setData).tag(8, WireType.LengthDelimited).bytes(setData)
    return decodeReply(CTRL[200].reply, base64Encode(w.tag(16, WireType.Varint).bool(true).join().finish())) as CtrlReply<200>
  }
  const target = (temperature: number) => ({ msg: 201, deviceId: 7, target: { temperature } })
  const range = new BinaryWriter().tag(2, WireType.Bit32).float(16).tag(3, WireType.Bit32).float(30).finish()

  it.each([['SetData 是空消息', new Uint8Array()], ['SetData 只有 min / max', range]])('%s：value 是真实的 0，照常显示和核对', (_n, bytes) => {
    const r = room(bytes)
    expect(toRoomViews(r)[0]).toMatchObject({ setTemp: 0, windSpeed: 0 })
    expect(matchRoomSet(target(0), r)).toMatchObject({ verdict: 'applied' })
    expect(matchRoomSet(target(24), r)).toMatchObject({ verdict: 'unchanged' })
  })
  it('SetData 整个缺失：没有读数（null），核对为无法核对，不当成 0', () => {
    const r = room(null)
    expect(toRoomViews(r)[0]).toMatchObject({ setTemp: null, windSpeed: null })
    for (const t of [0, 24]) expect(matchRoomSet(target(t), r)).toMatchObject({ verdict: 'unverifiable' })
  })
  it('setDataValue：只认对象，裸数值（旧格式的形状）不当读数', () => {
    expect([setDataValue({ value: 25.5 }), setDataValue({ value: 0 }), setDataValue({})]).toEqual([25.5, 0, 0])
    expect([undefined, null, 26, '26'].map(setDataValue)).toEqual([undefined, undefined, undefined, undefined])
  })
})

describe('解码前的线上类型核对不误拒合法的新格式', () => {
  const { LengthDelimited: L, Varint: V, Bit32: F, Bit64: D } = WireType
  /** 以后可能新增的未知字段：varint、32 位、64 位、字符串、packed 数组 */
  const unknown = (w: BinaryWriter) => w.tag(101, V).int32(1).tag(102, F).float(1).tag(103, D).double(1).tag(104, L).string('x')
    .tag(105, L).fork().int32(1).int32(300).int32(-1).join()
  /** 同一个嵌套字段出现两次：protobuf 规则是合并，后到的覆盖、没带的保留 */
  const twice = (w: BinaryWriter, no: number) => {
    w.tag(no, L).fork().tag(1, F).float(20).tag(2, F).float(16)
    unknown(w).join()
    return w.tag(no, L).fork().tag(1, F).float(26).tag(3, F).float(30).join()
  }
  const merged = { value: 26, min: 16, max: 30 }

  it('200：各层带未知字段、标量和 SetData 重复出现，照常解出', () => {
    const w = new BinaryWriter().tag(1, L).fork().tag(1, V).int64(7).tag(9, V).int32(0).tag(9, V).int32(1)
    unknown(twice(w, 6)).join()
    const r = decodeReply(CTRL[200].reply, base64Encode(unknown(w).finish())) as CtrlReply<200>
    expect(r.data).toHaveLength(1)
    expect(r.data[0]).toMatchObject({ id: 7, eco: 1, setTemp: merged })
  })
  it('210：同上', () => {
    const w = new BinaryWriter().tag(1, V).int64(7).tag(2, L).string('a').tag(6, V).int32(0).tag(6, V).int32(2)
    const r = decodeReply(CTRL[210].reply, base64Encode(unknown(twice(twice(w, 4), 5)).finish())) as CtrlReply<210>
    expect(r).toMatchObject({ id: 7, name: 'a', windSpeed: 2, dewPoint: merged, humiditySet: merged })
  })
})

describe('12/8 测试服真实回包（只读，期望值来自按线格式逐字段拆开的记录）', () => {
  const R210 = `/ctrl/${CTRL[210].route}`
  it('240829001 的 200：设定温度、风速取 value；房间13 的风速没编码 value，是真实的 0', () => {
    const r = decodeReply(CTRL[200].reply, LIVE_200_240829001) as CtrlReply<200>
    const set = (value: number, min: number, max: number) => ({ value, min, max, allowAuto: false })
    expect(r.data.map((x) => [x.id, x.name, x.setTemp, x.setHumi, x.windSpeed, x.eco, x.switch])).toEqual([
      [406658286, '房间11', set(26, 20, 28), undefined, set(5, 1, 5), 0, 1],
      [9579443843, '房间13', set(28, 20, 28), undefined, set(0, 1, 5), 1, 0],
      [9748702528, '房间12', set(24.5, 20, 28), undefined, set(3, 1, 5), 0, 0],
    ])
    expect(toRoomViews(r).map((x) => [x.name, x.setTemp, x.windSpeed, x.connected, x.endModes.length])).toEqual([
      ['房间11', 26, 5, true, 3], ['房间12', 24.5, 3, true, 3], ['房间13', 28, 0, true, 3],
    ])
    expect(matchRoomSet({ msg: 201, deviceId: 406658286, target: { temperature: 26 } }, r)).toMatchObject({ verdict: 'applied' })
  })
  it('260911001 的 210：露点 13、湿度 55；风速、开关没上线 = 0（低、关）；解码两次 sameRaw210 判相同', () => {
    const read = () => decodeReply(CTRL[210].reply, LIVE_210_260911001) as CtrlReply<210>
    expect(read()).toEqual({
      id: ID_260911001, name: 'TXFS500', controlType: 1, dewPoint: { value: 13, min: 13, max: 18 }, humiditySet: { value: 55, min: 45, max: 60 },
      windSpeed: 0, switch: 0, canChange: true,
    })
    const ok = (value: number) => ({ state: 'settable', value })
    expect(toSettingsView(read(), ID_260911001).fields).toEqual({ controlType: ok(1), dewPoint: ok(13), humiditySet: ok(55), windSpeed: ok(0), switch: ok(0) })
    expect(sameRaw210(read(), read())).toBe(true)
  })
  it('260911001（app_code 12）的 200 回包是 {}（没有 body）：空列表，不是读取失败', async () => {
    fakeBackend({ [R200]: () => json({}) })
    expect(await callCtrl(200, P1.id, {})).toEqual({ data: [] })
  })
  it('240829001（app_code 1）的 210：照旧归为「不支持」，不是读取失败', async () => {
    fakeBackend({ [R210]: () => json({ body: LIVE_210_240829001 }) })
    expect(await realFreshAirSource.settings(P1.id, ID_240829001)).toMatchObject({ kind: 'unsupported', detail: '该软件类型不支持此控制' })
  })
})

describe('旧格式回包（float / int32）：读取失败，不解出数值', () => {
  const FAIL = expect.objectContaining({ kind: 'server', message: '控制屏回复无法解析' })
  // 风速 2 后面正好是 eco 的两个字节：解码器把 2 当成长度、吞掉 eco，不报错
  const SILENT = oldReply200([{ id: 7, windSpeed: 2, eco: 1, switch: 1, isConnected: true }])

  it('为什么要自己查线上类型：生成的解码器会把这种旧回包悄悄解成 wind_speed = 0、eco = 0', () => {
    const [r] = fromBinary(pb.RoomTemperatureDataGetReplySchema, base64Decode(SILENT)).data
    expect([r.windSpeed?.value, r.eco, r.switch]).toEqual([0, 0, 1])
  })
  it.each([
    ['悄悄解错的那种', SILENT],
    ['只有设定温度', oldReply200([{ id: 7, setTemp: 26 }])],
    ['只有设定湿度', oldReply200([{ id: 7, setHumi: 50 }])],
    ['完整的一条', oldReply200([{ id: 7, name: '客厅', setTemp: 25.5, setHumi: 50, windSpeed: 100, eco: 1, switch: 1, isConnected: true }])],
    ['第二个房间才有设定值', oldReply200([{ id: 7 }, { id: 8, windSpeed: 3 }])],
  ])('200 %s', (_n, body) => {
    expect(() => decodeReply(CTRL[200].reply, body)).toThrow(FAIL)
  })
  it('210：11/25 实测的旧格式原文', () => {
    expect(() => decodeReply(CTRL[210].reply, R210_260911001_OLD)).toThrow(FAIL)
  })
  it('SetData 里面的类型不对（value 不是 float）也不解', () => {
    const inner = new BinaryWriter().tag(1, WireType.Varint).int32(26).finish()
    expect(() => decodeReply(CTRL[210].reply, base64Encode(new BinaryWriter().tag(1, WireType.Varint).int64(7).tag(4, WireType.LengthDelimited).bytes(inner).finish()))).toThrow(FAIL)
  })
  it('经 callCtrl 读取同样失败', async () => {
    fakeBackend({ [R200]: () => json({ body: SILENT }) })
    await expect(callCtrl(200, P1.id, {})).rejects.toMatchObject({ kind: 'server' })
  })
})
