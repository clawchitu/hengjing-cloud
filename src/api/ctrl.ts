// ctrl 同步消息（MessageType 200–210）与批量统一控制。
//
// 请求：POST /ctrl/<route> { project_id, user_id, body }，body 是 Query 的 protobuf 二进制的 base64；
// 响应：{ body }，是 Reply 的 base64（带每 76 字符的换行，解码前去掉空白）。
// 编解码用 @bufbuild/protobuf 由 proto/ctrl200.proto 生成（src/api/gen/）。int64 在边界上统一
// 转为 number，页面拿到的是普通对象（不含 $typeName）。
//
// 错误：HTTP 层的错误由 http.ts 归一（503 控制屏未连接、504 控制屏未应答等）；
// 另外 ctrl 的业务失败是 HTTP 200：
// - 设置类 Reply { success, msg }：success 不为 true 即失败，msg 是原因；
// - 读取类 Reply：控制屏把错误文案放在 #2 字段（proto 里没有这个字段，或 210 里 #2 是 name 但
//   回复里只有 #2），见 docs/api/实测记录-1124.md。
import { create, fromBinary, toBinary, ScalarType, type DescMessage, type MessageShape } from '@bufbuild/protobuf'
import { base64Decode, base64Encode, BinaryReader, BinaryWriter, WireType } from '@bufbuild/protobuf/wire'
import { getCurrentUserId } from './auth'
import { getConfig } from './config'
import { ApiError } from './errors'
import { assertEnumsDefined, assertNoImplicitZero, type WriteOp, type WriteProject } from './guard'
import { request, requestWrite } from './http'
import { checkUnifiedValues, MODE_UNCHANGED, unifiedFormOf } from './values'
import { FeatureSet_FieldPresence } from '@bufbuild/protobuf/wkt'
import * as pb from './gen/ctrl200_pb.js'

interface CtrlDef { route: string; query: DescMessage; reply: DescMessage; write?: WriteOp }

export const CTRL = {
  200: { route: 'room-temperature-data-get', query: pb.RoomTemperatureDataGetQuerySchema, reply: pb.RoomTemperatureDataGetReplySchema },
  201: { route: 'room-temperature-set', query: pb.RoomTemperatureSetQuerySchema, reply: pb.RoomTemperatureSetReplySchema, write: 'ctrl-201' },
  202: { route: 'fresh-dehumidifier-get', query: pb.FreshDehumidifierGetQuerySchema, reply: pb.FreshDehumidifierGetReplySchema },
  203: { route: 'unified-ctrl-set', query: pb.UnifiedCtrlSetQuerySchema, reply: pb.UnifiedCtrlSetReplySchema, write: 'ctrl-203' },
  204: { route: 'running-ctrl-set', query: pb.RunningCtrlSetQuerySchema, reply: pb.RunningCtrlSetReplySchema, write: 'ctrl-204' },
  205: { route: 'device-summary-get', query: pb.DeviceSummaryGetQuerySchema, reply: pb.DeviceSummaryGetReplySchema },
  206: { route: 'project-room-switch-set', query: pb.ProjectRoomSwitchSetQuerySchema, reply: pb.ProjectRoomSwitchSetReplySchema, write: 'ctrl-206' },
  207: { route: 'air-sensor-get', query: pb.TPAirSensorGetQuerySchema, reply: pb.TPAirSensorGetReplySchema },
  208: { route: 'air-sensor-data-hour-get', query: pb.TPAirSensorDataHourGetQuerySchema, reply: pb.TPAirSensorDataHourGetReplySchema },
  209: { route: 'room-temperature-data-hour-get', query: pb.TPRoomPanelDataHourGetQuerySchema, reply: pb.TPRoomPanelDataHourGetReplySchema },
  210: { route: 'running-ctrl-get', query: pb.RunningCtrlGetQuerySchema, reply: pb.RunningCtrlGetReplySchema },
} as const satisfies Record<number, CtrlDef>

export type CtrlType = keyof typeof CTRL

/** 生成的消息类型 → 页面用的普通对象：bigint 换成 number，去掉 $typeName / $unknown */
export type Plain<T> = T extends bigint ? number
  : T extends readonly (infer U)[] ? Plain<U>[]
  : T extends object ? { [K in keyof T as K extends '$typeName' | '$unknown' ? never : K]: Plain<T[K]> }
  : T

export type CtrlQuery<T extends CtrlType> = Plain<MessageShape<(typeof CTRL)[T]['query']>>
export type CtrlReply<T extends CtrlType> = Plain<MessageShape<(typeof CTRL)[T]['reply']>>

// ---------------------------------------------------------------------------
// 编解码

const INT64 = new Set<ScalarType>([ScalarType.INT64, ScalarType.UINT64, ScalarType.SINT64, ScalarType.FIXED64, ScalarType.SFIXED64])
const toBig = (v: unknown) => (typeof v === 'number' ? BigInt(Math.trunc(v)) : v)

/** 普通对象 → create() 的初始化参数：按 schema 把 int64 字段的 number 转成 bigint */
function toInit(schema: DescMessage, plain: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of schema.fields) {
    const v = plain[f.localName]
    if (v === undefined || v === null) continue
    if (f.fieldKind === 'scalar') out[f.localName] = INT64.has(f.scalar) ? toBig(v) : v
    else if (f.fieldKind === 'message') out[f.localName] = toInit(f.message, v as Record<string, unknown>)
    else if (f.fieldKind === 'list') {
      const arr = v as unknown[]
      out[f.localName] = f.listKind === 'message' ? arr.map((x) => toInit(f.message, x as Record<string, unknown>))
        : f.listKind === 'scalar' && INT64.has(f.scalar) ? arr.map(toBig) : arr
    } else out[f.localName] = v
  }
  return out
}

function toPlain(v: unknown): unknown {
  if (typeof v === 'bigint') {
    const n = Number(v)
    if (!Number.isSafeInteger(n)) throw new ApiError('server', `数值超出安全范围：${v}`)
    return n
  }
  if (Array.isArray(v)) return v.map(toPlain)
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) if (k !== '$typeName' && k !== '$unknown') out[k] = toPlain(x)
    return out
  }
  return v
}

/**
 * 值为 0 时也要显式写上线的字段（白名单，按消息全名登记顶层字段号；只能是 int32 标量）。
 * proto3 里值为默认值 0 的标量线上省略：206 只有 switch 一个字段，关 = 0 编码后是空串，后端回「body不能为空」，
 * 指令根本没发出去（实测记录-1125-下发 第十节 A5）。显式写出 tag + 0（0x08 0x00，base64 "CAA="）是 protobuf 合法的编码，
 * 解码端照常读成 0。
 * 203 / 批量统一控制的新风机开关（#5）、控制类型（#6）、风速（#9）也登记：0 是真实指令（关新风机、湿度控制、低风速），漏带的字段解出来同样是 0，
 * 只看解码后的值分不出来。显式写出之后，发送边界（guard.ts）按字节查这几个字段在不在，漏带的一律不发。
 * 其他消息的编码不变（201/204 的 -1、0 语义见下面写消息一节）。
 */
export const EXPLICIT_ZERO_FIELDS: Readonly<Record<string, readonly number[]>> = Object.freeze({
  [pb.ProjectRoomSwitchSetQuerySchema.typeName]: Object.freeze([1]),
  [pb.UnifiedCtrlSetQuerySchema.typeName]: Object.freeze([5, 6, 9]),
})

/** 白名单里的字段值为 0 时，在 proto3 编码后追加 tag + varint 0（字段顺序不影响解码） */
function explicitZeros(schema: DescMessage, plain: Record<string, unknown>): Uint8Array | null {
  const nos = EXPLICIT_ZERO_FIELDS[schema.typeName]
  if (!nos?.length) return null
  const w = new BinaryWriter()
  let any = false
  for (const no of nos) {
    const f = schema.fields.find((x) => x.number === no)
    // 只对 proto3 普通字段（隐式存在）做：optional 字段 toBinary 自己会写 0，再追加就成了重复字段
    if (!f || f.fieldKind !== 'scalar' || f.scalar !== ScalarType.INT32 || f.presence !== FeatureSet_FieldPresence.IMPLICIT) {
      throw new ApiError('bad_request', `显式写 0 的白名单字段须是 proto3 普通 int32：${schema.typeName} #${no}`)
    }
    if (plain[f.localName] === 0) { w.tag(no, WireType.Varint).int32(0); any = true }
  }
  return any ? w.finish() : null
}

export function encodeMessage(schema: DescMessage, plain: object = {}): string {
  const init = toInit(schema, plain as Record<string, unknown>)
  let bytes = toBinary(schema, create(schema, init as never))
  const extra = explicitZeros(schema, init)
  if (extra) {
    const out = new Uint8Array(bytes.length + extra.length)
    out.set(bytes)
    out.set(extra, bytes.length)
    bytes = out
  }
  return bytes.length ? base64Encode(bytes) : ''
}

/** 顶层字段扫描：字段号集合，以及 #2 的字符串值（若是长度分隔类型） */
function scanTopLevel(bytes: Uint8Array): { fields: Set<number>; field2?: string } {
  const r = new BinaryReader(bytes)
  const fields = new Set<number>()
  let field2: string | undefined
  while (r.pos < r.len) {
    const [no, wt] = r.tag()
    fields.add(no)
    if (no === 2 && wt === WireType.LengthDelimited) field2 = new TextDecoder().decode(r.bytes())
    else r.skip(wt, no)
  }
  return { fields, field2 }
}

/**
 * 200 / 210 的回包解码前逐字段核对线上类型（含嵌套消息），不符就抛错。
 * 12/8 起 set_temp 等字段沿用原字段号、从 float / int32 换成了嵌套消息 SetData。生成的解码器不看线上类型，会把旧格式的数值字节当成长度来读：
 * 有时抛错，有时悄悄解出 value = 0 并吞掉后面的字段。所以旧格式回包必须在这里拦下（读取失败），不能交给解码器
 */
const STRICT_WIRE: ReadonlySet<string> = new Set([pb.RoomTemperatureDataGetReplySchema.typeName, pb.RunningCtrlGetReplySchema.typeName])
function scalarWire(t: ScalarType): WireType {
  switch (t) {
    case ScalarType.STRING: case ScalarType.BYTES: return WireType.LengthDelimited
    case ScalarType.FLOAT: case ScalarType.FIXED32: case ScalarType.SFIXED32: return WireType.Bit32
    case ScalarType.DOUBLE: case ScalarType.FIXED64: case ScalarType.SFIXED64: return WireType.Bit64
    default: return WireType.Varint
  }
}
function assertWireTypes(schema: DescMessage, bytes: Uint8Array): void {
  const r = new BinaryReader(bytes)
  while (r.pos < r.len) {
    const [no, wt] = r.tag()
    const f = schema.fields.find((x) => x.number === no)
    const sub = f?.fieldKind === 'message' || (f?.fieldKind === 'list' && f.listKind === 'message') ? f.message : undefined
    const want = sub ? WireType.LengthDelimited : f?.fieldKind === 'scalar' ? scalarWire(f.scalar) : undefined
    if (want !== undefined && wt !== want) throw new Error(`${schema.typeName} #${no} 的线上类型是 ${wt}，应为 ${want}`)
    if (sub) assertWireTypes(sub, r.bytes())
    else r.skip(wt, no)
  }
}

/** 解出 Reply；ctrl 业务失败时抛 ApiError('ctrl') */
export function decodeReply(schema: DescMessage, body: string | undefined): unknown {
  const b64 = (body ?? '').replace(/\s+/g, '')
  let bytes: Uint8Array
  let msg: Record<string, unknown>
  try {
    bytes = b64 ? base64Decode(b64) : new Uint8Array()
    if (STRICT_WIRE.has(schema.typeName)) assertWireTypes(schema, bytes)
    msg = toPlain(fromBinary(schema, bytes)) as Record<string, unknown>
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError('server', '控制屏回复无法解析', { cause: e })
  }
  const hasSuccess = schema.fields.some((f) => f.localName === 'success')
  if (hasSuccess) {
    if (msg.success !== true) throw new ApiError('ctrl', (msg.msg as string) || '下发失败')
    return msg
  }
  const { fields, field2 } = scanTopLevel(bytes)
  const declares2 = schema.fields.some((f) => f.number === 2)
  if (field2 !== undefined && (!declares2 || (fields.size === 1 && schema.fields.length > 1))) {
    throw new ApiError('ctrl', field2 || '操作失败')
  }
  return msg
}

// ---------------------------------------------------------------------------
// 写消息：每个字段都必须显式给出（类型必填 + 运行时校验），绝不依赖 proto3 默认值 0，
// 因为 0 在这些字段上的含义是「关闭」「湿度控制」等真实指令。不改的数值标量一律传 -1，end_modes 不改传 []；
// 枚举字段用该枚举里定义的「不变」值（ENUM_UNCHANGED：203 system_mode = 0 = OPERATION_MODE_NONE），绝不传 -1。

export const WRITE_CTRL = [201, 203, 204, 206] as const
export type WriteCtrlType = (typeof WRITE_CTRL)[number]
export type ReadCtrlType = Exclude<CtrlType, WriteCtrlType>
export const isWriteCtrl = (t: number): t is WriteCtrlType => (WRITE_CTRL as readonly number[]).includes(t)

/** 写消息的完整 Query：所有字段必填 */
export type WriteQuery<T extends WriteCtrlType> = CtrlQuery<T>

/** 校验写消息每个字段都在且合法（数值有限、字符串、布尔、列表）；缺一个就拒绝下发 */
export function validateWriteQuery(schema: DescMessage, q: unknown, path = ''): void {
  if (!q || typeof q !== 'object') throw new ApiError('bad_request', `写消息缺少内容：${path || schema.name}`)
  const o = q as Record<string, unknown>
  for (const f of schema.fields) {
    const name = path + f.localName
    const v = o[f.localName]
    if (v === undefined || v === null) throw new ApiError('bad_request', `写消息缺少字段：${name}`)
    if (f.fieldKind === 'list') {
      if (!Array.isArray(v)) throw new ApiError('bad_request', `写消息字段应为列表：${name}`)
      if (f.listKind === 'message') v.forEach((x, i) => validateWriteQuery(f.message, x, `${name}[${i}].`))
    } else if (f.fieldKind === 'message') {
      validateWriteQuery(f.message, v, name + '.')
    } else if (f.fieldKind === 'enum' || (f.fieldKind === 'scalar' && f.scalar !== ScalarType.STRING && f.scalar !== ScalarType.BOOL && f.scalar !== ScalarType.BYTES)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new ApiError('bad_request', `写消息字段不是有效数值：${name}`)
    } else if (f.fieldKind === 'scalar' && f.scalar === ScalarType.STRING) {
      if (typeof v !== 'string') throw new ApiError('bad_request', `写消息字段应为字符串：${name}`)
    } else if (f.fieldKind === 'scalar' && f.scalar === ScalarType.BOOL) {
      if (typeof v !== 'boolean') throw new ApiError('bad_request', `写消息字段应为布尔值：${name}`)
    }
  }
}

const U = -1 // 后端约定：数值字段不变
type Changes<T extends WriteCtrlType, Fixed extends string> = Partial<Omit<WriteQuery<T>, Fixed>>

/**
 * 203 运行模式「不变」：0 = OPERATION_MODE_NONE（定义在 values.ts，这里转出给组装方用）。
 * 不能传 -1：-1 不在枚举里，后端 Java 解码报「Can't get the number of an unknown enum value」，网关等 10 秒回 504，指令没执行
 * （#60 之后 11/25 15:19、15:31 真机）；15:35 真机传 0、其余字段 -1：HTTP 仍回 504（网关），但回读温度已生效、房间开关和房间模式没被带动；
 * 15:36 传 0 改回原值回 200 success。
 * proto3 里 0 不上线（字段 #2 省略），后端解出的就是 NONE。
 */
export { MODE_UNCHANGED, assertEnumsDefined }

/**
 * 枚举字段的「不变」值，按枚举全名登记。只登记 proto 里明确写了「不变」的枚举值（docs/api/ctrlcb.proto）：
 * - ctrlcb.v1.UnifiedCtrlSetQuery.OperatingMode：OPERATION_MODE_NONE = 0 「不变」
 * 没登记的枚举字段不进「全部不变」底板：调用方不明确给值就缺字段（validateWriteQuery 拒发），不猜它的「不变」。
 */
export const ENUM_UNCHANGED: Readonly<Record<string, number>> = Object.freeze({
  [pb.UnifiedCtrlSetQuery_OperatingModeSchema.typeName]: MODE_UNCHANGED,
})

/**
 * 写消息的「全部不变」底板：所有数值标量（含嵌套消息里的）填 -1，枚举填 ENUM_UNCHANGED 登记的「不变」值，列表填 []（end_modes 不改传空列表）；
 * 字符串、布尔、没登记「不变」的枚举不在底板里，由组装函数显式给出（validateWriteQuery 会拦缺的）。
 * 以后 proto 新增字段也会自动落在底板里（src/api/__tests__/writeEncode.test.ts 遍历字段描述钉住）
 */
export function unchangedOf(schema: DescMessage): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of schema.fields) {
    if (f.fieldKind === 'list' || f.fieldKind === 'map') out[f.localName] = f.fieldKind === 'map' ? {} : []
    else if (f.fieldKind === 'message') out[f.localName] = unchangedOf(f.message)
    else if (f.fieldKind === 'enum') { if (Object.hasOwn(ENUM_UNCHANGED, f.enum.typeName)) out[f.localName] = ENUM_UNCHANGED[f.enum.typeName] }
    else if (f.scalar !== ScalarType.STRING && f.scalar !== ScalarType.BOOL && f.scalar !== ScalarType.BYTES) out[f.localName] = U
  }
  return out
}

/** 组装函数记下的「明确给出的字段」（目标 id 与用户改动）：编码前的最后防线据此判断 0 是否来自明确选择 */
const explicitFields = new WeakMap<object, ReadonlySet<string>>()
/** 某个写消息明确给出的字段；不是 build* 组装的（没有登记）返回空集合，此时任何数值 0 都会被拒发 */
export const explicitFieldsOf = (q: object): ReadonlySet<string> => explicitFields.get(q) ?? new Set()

/** 先铺「全部不变」底板，再用明确给出的字段覆盖（undefined、null 视为不变），并登记这些字段 */
function assemble<T extends WriteCtrlType>(type: T, given: Record<string, unknown>): WriteQuery<T> {
  const out = unchangedOf(CTRL[type].query)
  const explicit = new Set<string>()
  for (const [k, v] of Object.entries(given)) {
    if (v === undefined || v === null) continue
    out[k] = v
    explicit.add(k)
  }
  explicitFields.set(out, explicit)
  return out as WriteQuery<T>
}

/** 201 房间温控设置：只改给出的项，其余标量 -1，末端不改传 []（改了就完整回传，末端 switch 回传读到的值） */
export function buildRoomTemperatureSet(equipmentId: number, changes: Changes<201, 'equipmentId'> = {}): WriteQuery<201> {
  return assemble(201, { ...changes, equipmentId })
}

/**
 * 203 统一控制：没改的开关、温度为 -1，没改的运行模式为 0（OPERATION_MODE_NONE，见 MODE_UNCHANGED）。
 * 新风的 5 个字段（#5–#9，独立空气系统 app_code 12 的表单才有）没改的同样是底板的 -1。取值规则见 values.ts 的 checkUnifiedValues：
 * 批量下发在 sendUnifiedCtrls 里按目标项目的应用类型查一次，发送边界（guard.ts）从项目对象上读应用类型再查一次
 */
export function buildUnifiedCtrlSet(changes: Changes<203, never> = {}): WriteQuery<203> {
  return assemble(203, { ...changes })
}

/** 204 运行控制设置：id、name 必给，其余不改为 -1 */
export function buildRunningCtrlSet(id: number, name: string, changes: Changes<204, 'id' | 'name'> = {}): WriteQuery<204> {
  return assemble(204, { ...changes, id, name })
}

/**
 * 206 全部房间开关：必须明确 true 开 / false 关。0 是「全项目房间关闭」，破坏面最大，
 * 所以不做任何真假值转换：undefined、null、'false'、0/1 等非布尔值一律拒绝（值可能来自 any）。
 * 线上：关 = "CAA="（switch 显式写 0，见 EXPLICIT_ZERO_FIELDS），开 = "CAE="；发送边界只认这两个（guard.ts BODY_206）。
 */
export function buildProjectRoomSwitchSet(on: boolean): WriteQuery<206> {
  if (typeof on !== 'boolean') throw new ApiError('bad_request', `206 全部房间开关须明确传 true 或 false，收到：${on === null ? 'null' : typeof on}`)
  return assemble(206, { switch: on ? 1 : 0 })
}

/**
 * 写消息编码 + 最后防线：编码后再解码（proto3 里没上线的字段解出来就是 0，和后端看到的一样），
 * 先查所有枚举字段都是枚举里定义过的值（assertEnumsDefined），再交给 guard.ts 的 assertNoImplicitZero：除了明确给出的字段，
 * 任何数值为 0 一律拒发（203 运行模式例外：0 = NONE 是合法的「不变」）；203 运行模式只能是 0 或界面可选的模式，-1 拒发
 */
export function encodeWrite(op: WriteOp, schema: DescMessage, query: object): string {
  let body: string
  let decoded: Record<string, unknown>
  try {
    body = encodeMessage(schema, query)
    decoded = toPlain(fromBinary(schema, body ? base64Decode(body) : new Uint8Array())) as Record<string, unknown>
  } catch (e) {
    // 非整数、超范围等编码异常：统一成 bad_request，不发（原始异常放在 cause 里）
    if (e instanceof ApiError) throw e
    throw new ApiError('bad_request', `写消息编码失败，未下发：${e instanceof Error ? e.message : String(e)}`, { cause: e })
  }
  // 空 body 后端一律拒收（「body不能为空」），也说明有字段没上线：不发
  if (!body) throw new ApiError('write_blocked', '写消息编码为空，未下发')
  assertEnumsDefined(schema, decoded)
  assertNoImplicitZero(op, decoded, explicitFieldsOf(query))
  return body
}

// ---------------------------------------------------------------------------
// 调用

export interface CtrlOptions { signal?: AbortSignal; userId?: string; /** 只对写消息有效：见 requestWrite 的 beforeSend */ beforeSend?: () => boolean }

/** 只读 ctrl 消息（200/202/205/207–210）。写消息号直接拒绝，须用 writeCtrl() */
export async function callCtrl<T extends ReadCtrlType>(type: T, projectId: string, query?: Partial<CtrlQuery<T>>, opts: CtrlOptions = {}): Promise<CtrlReply<T>> {
  if (isWriteCtrl(type)) throw new ApiError('write_blocked', `写消息 ${type} 只能经 writeCtrl() 下发`)
  const def: CtrlDef = CTRL[type]
  const res = await request<{ body?: string }>(`/ctrl/${def.route}`, {
    body: { project_id: projectId, user_id: opts.userId ?? getCurrentUserId(), body: encodeMessage(def.query, query ?? {}) },
    timeoutMs: getConfig().ctrlTimeoutMs,
    signal: opts.signal,
  })
  return decodeReply(def.reply, res.body) as CtrlReply<T>
}

/**
 * 写 ctrl 消息（201/203/204/206）。Query 必须完整（用 build* 组装），经 requestWrite() 过写防护；
 * 不重试，超时提示「结果未知」，由页面回读确认。
 */
export async function writeCtrl<T extends WriteCtrlType>(type: T, project: WriteProject, query: WriteQuery<T>, opts: CtrlOptions = {}): Promise<CtrlReply<T>> {
  if (!isWriteCtrl(type)) throw new ApiError('bad_request', `不是写消息：${type}`)
  const def: CtrlDef = CTRL[type]
  validateWriteQuery(def.query, query)
  const body = encodeWrite(def.write!, def.query, query)
  const res = await requestWrite<{ body?: string }>(def.write!, [project],
    { user_id: opts.userId ?? getCurrentUserId(), body },
    { timeoutMs: getConfig().ctrlTimeoutMs, signal: opts.signal, beforeSend: opts.beforeSend })
  return decodeReply(def.reply, res.body) as CtrlReply<T>
}

/**
 * 批量统一控制：POST /ctrl/unified-ctrls-send（操作人由后端取登录用户，不传 user_id）。立即返回 { batch_id, total }，
 * 执行结果异步写进记录（getUnifiedCtrlsRecords）。beforeSend 同 writeCtrl：写锁 claim 放在链的最后。不重试
 */
export async function sendUnifiedCtrls(projects: readonly (WriteProject & { programCode?: number | string | null })[], query: WriteQuery<203>, opts: { beforeSend?: () => boolean } = {}) {
  validateWriteQuery(pb.UnifiedCtrlSetQuerySchema, query)
  // 一份指令发给全部项目：目标项目必须属于同一套表单（同一个集成项目里 app_code 相同，这里只是兜底），指令要符合这套表单
  const forms = new Set(projects.map((p) => unifiedFormOf(p.programCode)))
  if (forms.size > 1) throw new ApiError('write_blocked', '所选项目的应用类型不同，不能用同一份指令下发，未下发')
  const bad = checkUnifiedValues(query, [...forms][0])
  if (bad) throw new ApiError('write_blocked', `${bad}，未下发`)
  const body = encodeWrite('unified-ctrls-send', pb.UnifiedCtrlSetQuerySchema, query)
  return requestWrite<{ batch_id?: string; total?: number | string }>('unified-ctrls-send', projects,
    { body },
    { timeoutMs: getConfig().ctrlTimeoutMs, beforeSend: opts.beforeSend })
}

/** 批量统一控制执行记录（只读，接口按创建时间倒序）；timeoutMs 不给用默认请求超时 */
export function getUnifiedCtrlsRecords(
  filter: { page_options?: { page: number; limit: number }; batch_id?: string; project_id?: string; operator_id?: string } = {}, signal?: AbortSignal, timeoutMs?: number,
) {
  return request<{ records?: Array<Record<string, unknown>>; total?: string | number }>('/ctrl/unified-ctrls-records', { body: filter, signal, timeoutMs })
}
