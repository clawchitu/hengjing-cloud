// 12/8 新版 ctrlcb.proto：203 的新风 4 个字段每次都显式 -1；200 / 210 的 SetData「缺失」和「0」分得开；旧格式回包按读取失败处理。
// 期望的字节都手工写出或逐字段扫描，不靠同一份 schema 自己编、自己解。
import { fromBinary } from '@bufbuild/protobuf'
import { base64Decode, base64Encode, BinaryReader, BinaryWriter, WireType } from '@bufbuild/protobuf/wire'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sameRaw210 } from '@/features/freshAir/edit'
import { toSettingsView } from '@/features/freshAir/model'
import { realFreshAirSource } from '@/features/freshAir/source'
import { ID_240829001, ID_260911001, R210_260911001_OLD } from '@/features/freshAir/__tests__/fixtures'
import { toRoomViews } from '@/features/thermostat/model'
import { readUnifiedSnapshot, summarizeRooms } from '@/features/unified/batch'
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

/** 线上字节里 #5–#8 的 [字段号, 线上类型, 值] */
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
const ALL_MINUS_1 = [[5, WireType.Varint, -1], [6, WireType.Varint, -1], [7, WireType.Bit32, -1], [8, WireType.Bit32, -1]]

describe('203：新风 4 个字段（#5–#8）每次都显式 -1', () => {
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
  for (const op of ['ctrl-203', 'unified-ctrls-send'] as const) {
    it(`${op} 发送边界：旧前端的 body（4 个都没带）、漏带任意一个、值不是 -1，都拒发`, async () => {
      const be = be203()
      const bodies = ['CP///////////wEYASUAAIC/']
      for (const k of FRESH_203) {
        bodies.push(encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...full, [k]: undefined }))
        for (const v of [0, 1, 14]) bodies.push(encodeMessage(pb.UnifiedCtrlSetQuerySchema, { ...full, [k]: v }))
      }
      for (const body of bodies) await expect(requestWrite(op, [P1], { body })).rejects.toMatchObject({ kind: 'write_blocked', message: expect.stringMatching(/必须显式传 -1，未下发/) })
      expect(be.calls).toHaveLength(0)
      await requestWrite(op, [P1], { body: encodeMessage(pb.UnifiedCtrlSetQuerySchema, full) })
      expect(be.calls).toHaveLength(1)
    })
  }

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
    expect(summarizeRooms(r.data).perRoom?.roomTemp).toEqual([26, 28, 24.5])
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
    expect(await readUnifiedSnapshot(P1.id, new AbortController().signal)).toMatchObject({ rooms: 0, roomTemp: null })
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
