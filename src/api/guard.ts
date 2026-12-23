// 写操作防护。所有下发类接口（ctrl 201、203、204、206 和批量统一控制）只有一个入口：
// http.ts 的 requestWrite()，它在发送前调用这里的 assertWriteAllowed()；普通的 request()
// 遇到写接口路径（先规范化再判断，见 normalizePath）或非规范路径直接拒绝。
// 规则（方案 3.6，按 S4 要求简化）：
// - writeMode='off'：全部拦截；
// - 默认 writeMode='test-only'：只在测试环境放行，生产环境一律拦截；
// - 生产环境下发必须在运行时配置里显式写 writeMode='on'（须负责人确认）；
// - 项目白名单 writeProjectCodes 按项目 code 比对（任何环境都生效）：只放行名单里的 code，
//   名单为空则拒绝所有写操作；code 缺失、为空串、不是字符串一律拒绝。请求里用的是后端实体 id。
//   例外：测试环境的配置写 writeProjectCodes: '*' 时不查「在不在名单」（cfg.writeAnyProject），其余检查照旧；生产环境写 '*' 等于空名单。
// 判断不出环境时 config.ts 按生产处理，所以「不确定」等于「拦截」。
import { fromBinary, ScalarType, type DescMessage } from '@bufbuild/protobuf'
import { base64Decode, base64Encode, BinaryReader, WireType } from '@bufbuild/protobuf/wire'
import { getConfig, type RuntimeConfig } from './config'
import { ApiError } from './errors'
import { checkUnifiedValues, isSendableMode, UNCHANGED, unifiedFormOf, type UnifiedForm, type UnifiedValues } from './values'
import * as pb from './gen/ctrl200_pb.js'

/** 写接口 → 路径（相对 apiBase） */
export const WRITE_ROUTES = {
  'ctrl-201': '/ctrl/room-temperature-set',
  'ctrl-203': '/ctrl/unified-ctrl-set',
  'ctrl-204': '/ctrl/running-ctrl-set',
  'ctrl-206': '/ctrl/project-room-switch-set',
  'unified-ctrls-send': '/ctrl/unified-ctrls-send',
} as const

export type WriteOp = keyof typeof WRITE_ROUTES
export const WRITE_OPS = Object.keys(WRITE_ROUTES) as WriteOp[]

/**
 * 路径规范化（用于判断是否写接口，按 fetch/URL 的归一规则从严处理）：
 * 去掉空白和控制字符、反斜杠当斜杠、去掉查询串和锚点、解百分号编码、
 * 处理 . 和 ..、合并重复斜杠、转小写、去掉开头的 /v1。
 */
export function normalizePath(path: string): string {
  let s = String(path).replace(/[\u0000-\u0020\u007f]/g, '').replace(/\\/g, '/').split(/[?#]/)[0]
  for (let i = 0; i < 3; i++) {
    try {
      const d = decodeURIComponent(s)
      if (d === s) break
      s = d.replace(/[\u0000-\u0020\u007f]/g, '').replace(/\\/g, '/').split(/[?#]/)[0]
    } catch { break }
  }
  const out: string[] = []
  for (const seg of s.toLowerCase().split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return ('/' + out.join('/')).replace(/^\/v1(?=\/|$)/, '') || '/'
}

/** 路径里是否有非规范写法（. 或 .. 段、反斜杠、空白或控制字符）；request() 直接拒绝这类路径 */
export function isNonCanonicalPath(path: string): boolean {
  const p = String(path).split(/[?#]/)[0]
  return /[\\\u0000-\u0020\u007f]/.test(p) || /(^|\/)\.{1,2}(\/|$)/.test(p) || /%(2e|5c|2f|0[0-9a-f]|1[0-9a-f]|20)/i.test(p)
}

const WRITE_PATHS = new Set<string>(Object.values(WRITE_ROUTES))

/**
 * 是否写接口路径（先 normalizePath）。除了已登记的 5 个，ctrl 下所有 *-set / *-send /
 * 透传控制消息也按写处理，防止以后新增的下发接口不小心走普通请求；ctrl 段出现在任意层级都算。
 */
export function isWritePath(path: string): boolean {
  const p = normalizePath(path)
  return WRITE_PATHS.has(p) || /(^|\/)ctrl\/[^/]*(-set|-send|-ctrl-message)$/.test(p) || /(^|\/)ctrl\/(trans|pass)-ctrl-message/.test(p)
}

export type WriteDecision = { ok: true } | { ok: false; reason: string }

/** 写操作的目标项目：code 用于白名单比对，id（后端实体 id）用于请求体 */
/** programCode（app_code）只有批量统一控制的发送边界看（unifiedFormOfTargets）：决定新风 5 项放不放开；写防护的名单只认 id / code */
export interface WriteProject { id: string; code: string; programCode?: number | string | null }

/** 只读一次 id / code 并校验类型，得到不可变快照（防 getter 前后取值不同）；不合规返回 null */
export function snapshotProject(p: unknown): WriteProject | null {
  if (!p || typeof p !== 'object') return null
  let id: unknown, code: unknown
  try { ({ id, code } = p as Record<string, unknown>) } catch { return null }
  // 首尾有空白也拒绝：id 会原样写进请求体，code 要和名单精确相等
  if (typeof id !== 'string' || !id || id.trim() !== id || typeof code !== 'string' || !code || code.trim() !== code) return null
  return Object.freeze({ id, code })
}

function decide(op: WriteOp, projects: readonly (WriteProject | null)[], cfg: RuntimeConfig): WriteDecision {
  if (!WRITE_OPS.includes(op)) return { ok: false, reason: `未登记的写操作：${op}` }
  if (cfg.writeMode === 'off') return { ok: false, reason: '下发已关闭（writeMode=off）' }
  if (cfg.apiEnv !== 'test' && cfg.writeMode !== 'on') return { ok: false, reason: '生产环境下发未开启' }
  if (!projects.length) return { ok: false, reason: '未指定项目' }
  if (projects.some((p) => p === null)) return { ok: false, reason: '项目缺少有效的 id 或 code' }
  // 不限项目只跳过下面的名单比对；这里再查一次 apiEnv，生产环境无论如何都要过名单
  if (cfg.writeAnyProject === true && cfg.apiEnv === 'test') return { ok: true }
  const allow = Array.isArray(cfg.writeProjectCodes) ? cfg.writeProjectCodes : []
  if (!allow.length) return { ok: false, reason: '下发名单为空' }
  const outside = (projects as WriteProject[]).filter((p) => !allow.includes(p.code)).map((p) => p.code)
  if (outside.length) return { ok: false, reason: `项目不在下发名单内：${outside.join('、')}` }
  return { ok: true }
}

export function checkWrite(op: WriteOp, projects: readonly unknown[], cfg: RuntimeConfig = getConfig()): WriteDecision {
  if (!Array.isArray(projects)) return { ok: false, reason: '未指定项目' }
  return decide(op, projects.map(snapshotProject), cfg)
}

/**
 * 通过则返回项目快照（之后请求体只能用这份快照里的 id），不通过抛 write_blocked。
 * 同一 id 出现多次按一个处理；同一 id 对应不同 code 视为数据异常，拒绝。
 */
export function assertWriteAllowed(op: WriteOp, projects: readonly unknown[], cfg: RuntimeConfig = getConfig()): WriteProject[] {
  const snaps = Array.isArray(projects) ? projects.map(snapshotProject) : []
  const d = decide(op, snaps, cfg)
  if (!d.ok) throw new ApiError('write_blocked', d.reason)
  const byId = new Map<string, WriteProject>()
  for (const p of snaps as WriteProject[]) {
    const prev = byId.get(p.id)
    if (prev && prev.code !== p.code) throw new ApiError('write_blocked', '同一项目 id 对应了不同的 code')
    byId.set(p.id, p)
  }
  return [...byId.values()]
}

/**
 * 写消息内容的最后防线（ctrl.ts 的 encodeWrite 在编码后再解码，把解出来的值交给这里，和后端看到的一致）：
 * - 后端口径「0 是真实值，数值字段不变传 -1」，而 proto3 里没赋值的标量编码后就是 0。所以除了明确给出的字段（目标 id、用户改动），
 *   任何数值为 0 一律拒发。明确给出的列表（end_modes 完整回传）里的值是读到的原样，不逐项查；没给的列表必须为空。
 * - 例外：203（含批量统一控制）的运行模式 system_mode 是枚举 OperatingMode，0 = OPERATION_MODE_NONE 就是「不变」（proto 注释；
 *   11/25 15:35 真机确认），所以这一项的 0 合法。反过来它只能是 0 或界面可选的模式（values.ts OPERATING_MODES）：
 *   -1 不在枚举里（11/25 #60 之后传 -1：后端报 unknown enum、网关 504、指令没执行），-1 和其他枚举外的值一律拒发。
 */
export function assertNoImplicitZero(op: WriteOp, decoded: Readonly<Record<string, unknown>>, explicit: ReadonlySet<string>): void {
  const is203 = op === 'ctrl-203' || op === 'unified-ctrls-send'
  if (is203) {
    if (decoded.systemMode === -1) throw new ApiError('write_blocked', '运行模式为 -1（枚举里没有 -1，不变应传 0 = OPERATION_MODE_NONE），未下发')
    if (!isSendableMode(decoded.systemMode)) throw new ApiError('write_blocked', `运行模式 ${String(decoded.systemMode)} 不是可选的模式，未下发`)
  }
  const walk = (o: Readonly<Record<string, unknown>>, path: string, top: boolean) => {
    for (const [k, v] of Object.entries(o)) {
      const name = path + k
      if (top && explicit.has(k)) continue
      // 203 运行模式的 0 是枚举里的「不变」，上面已按枚举查过
      if (top && is203 && k === 'systemMode') continue
      if (typeof v === 'number' && v === 0) throw new ApiError('write_blocked', `写消息字段 ${name} 为 0 但不是明确的改动（不变应传 -1），未下发`)
      if (Array.isArray(v)) {
        if (v.length) throw new ApiError('write_blocked', `写消息字段 ${name} 不是明确的改动，应为空列表，未下发`)
      } else if (v && typeof v === 'object') walk(v as Record<string, unknown>, name + '.', false)
    }
  }
  walk(decoded, '', true)
}

/**
 * 写消息里所有枚举字段（含嵌套消息、列表）的值都必须是该枚举里定义过的值；-1 等枚举外的值一律拒发（write_blocked）。
 * proto3 枚举是开放的，编码不拦枚举外的值，但后端 Java 解码会报 unknown enum（11/25 203 传 -1 → 504、没执行）。
 * 对解码后的值检查（和后端看到的一致：没上线的枚举字段解出 0）。map 字段写消息里没有，出现就拒发
 */
export function assertEnumsDefined(schema: DescMessage, decoded: Readonly<Record<string, unknown>>, path = ''): void {
  const check = (x: unknown, e: { typeName: string; values: readonly { number: number }[] }, at: string) => {
    if (typeof x !== 'number' || !e.values.some((ev) => ev.number === x)) {
      throw new ApiError('write_blocked', `写消息字段 ${at} 的值 ${String(x)} 不在枚举 ${e.typeName} 里，未下发`)
    }
  }
  for (const f of schema.fields) {
    const name = path + f.localName
    const v = decoded[f.localName]
    if (f.fieldKind === 'enum') check(v, f.enum, name)
    else if (f.fieldKind === 'message') { if (v && typeof v === 'object') assertEnumsDefined(f.message, v as Record<string, unknown>, name + '.') }
    else if (f.fieldKind === 'list') {
      if (!Array.isArray(v)) continue
      if (f.listKind === 'enum') v.forEach((x, i) => check(x, f.enum, `${name}[${i}]`))
      else if (f.listKind === 'message') v.forEach((x, i) => assertEnumsDefined(f.message, x as Record<string, unknown>, `${name}[${i}].`))
    } else if (f.fieldKind === 'map') throw new ApiError('write_blocked', `写消息字段 ${name} 是 map，未核对过，未下发`)
  }
}

/** 写接口 → 请求体里 body 的 Query schema（批量统一控制与 203 同一个 Query） */
export const WRITE_QUERY_SCHEMAS: Readonly<Record<WriteOp, DescMessage>> = Object.freeze({
  'ctrl-201': pb.RoomTemperatureSetQuerySchema,
  'ctrl-203': pb.UnifiedCtrlSetQuerySchema,
  'ctrl-204': pb.RunningCtrlSetQuerySchema,
  'ctrl-206': pb.ProjectRoomSwitchSetQuerySchema,
  'unified-ctrls-send': pb.UnifiedCtrlSetQuerySchema,
})

/**
 * 206 线上只有这两种 body：关 = switch 显式写 0（0x08 0x00），开 = switch 1（0x08 0x01）。
 * 旧的「关 = 空 body」后端拒收（「body不能为空」，实测记录-1125-下发 第十节 A5），已不再产生；空串和其他写法在发送边界拒发
 */
export const BODY_206 = Object.freeze({ off: 'CAA=', on: 'CAE=' } as const)

/**
 * 203 / 批量统一控制里新风的 5 个字段（#5–#8 12/8 新增，风速 #9 12/14 新增）。不控制必须显式传 -1：省略等于 0，而 0 是真实指令（关新风机、湿度控制、低风速）。
 * - 单项目 203（ctrl-203）：没有任何界面用它改这 5 项，发送边界只认 -1，漏带（解出 0）和其他值一律拒发。
 * - 批量统一控制（unified-ctrls-send）：只有目标项目全是独立空气系统（app_code 12）时可以改这 5 项，其他应用类型（和没给应用类型的）
 *   同样只认 -1。应用类型从传给 requestWrite 的项目对象上读（unifiedFormOfTargets）。放开的那一种再按 values.ts 的 checkUnifiedValues
 *   查：取值范围、「设了露点 / 湿度必须带对应的控制类型」、不能带房间开关 / 温度、模式必须是这套表单的。
 *   0 只能来自用户明确的选择，两道防线：build* 没登记的 0 在 ctrl.ts encodeWrite 的 assertNoImplicitZero 里拦下；
 *   发送边界按字节查这 5 个字段都按 proto 的线上类型写出来了、各一次（明确的 0 是显式写出的，见 ctrl.ts EXPLICIT_ZERO_FIELDS），漏带的不发——直接调 requestWrite 也绕不过
 */
export const FRESH_203 = Object.freeze(['freshDehumidifierSwitch', 'controlType', 'dewPoint', 'humiditySet', 'windSpeed'] as const)

/** FRESH_203 各字段的 proto 字段号（顺序同 FRESH_203）。风速 #9 是 12/14 新增：0 = 低是真实指令，不改也必须显式传 -1 */
const FRESH_203_NO = [5, 6, 7, 8, 9] as const

function scalarWire(t: ScalarType): WireType {
  switch (t) {
    case ScalarType.STRING: case ScalarType.BYTES: return WireType.LengthDelimited
    case ScalarType.FLOAT: case ScalarType.FIXED32: case ScalarType.SFIXED32: return WireType.Bit32
    case ScalarType.DOUBLE: case ScalarType.FIXED64: case ScalarType.SFIXED64: return WireType.Bit64
    default: return WireType.Varint
  }
}

/**
 * 写请求体的字节逐字段核对（含嵌套消息），返回顶层各字段号出现的次数。不合规就抛错（调用方转成 write_blocked）：
 * - 每个字段的线上类型必须和 proto 一致。生成的解码器不看线上类型（见 ctrl.ts assertWireTypes 的说明），线上类型不对的字段
 *   本地照样解出值，而按规范实现的解码器会把它当未知字段跳过、等于没带（解成 0）——两边看到的不是同一份指令；
 * - 不能有 proto 里没有的字段、分组；
 * - 单值字段不能出现两次（后出现的会覆盖前面的）。列表字段可以是逐个写或 packed
 */
function scanWriteWire(schema: DescMessage, bytes: Uint8Array): Map<number, number> {
  const out = new Map<number, number>()
  const r = new BinaryReader(bytes)
  while (r.pos < r.len) {
    const [no, wt] = r.tag()
    const f = schema.fields.find((x) => x.number === no)
    if (!f) throw new Error(`${schema.typeName} 没有字段 #${no}`)
    const n = (out.get(no) ?? 0) + 1
    out.set(no, n)
    const list = f.fieldKind === 'list'
    if (!list && n > 1) throw new Error(`${schema.typeName} #${no} 出现了 ${n} 次`)
    const kind = list ? f.listKind : f.fieldKind
    if (kind === 'message') {
      if (wt !== WireType.LengthDelimited) throw new Error(`${schema.typeName} #${no} 的线上类型是 ${wt}`)
      scanWriteWire(f.message!, r.bytes())
      continue
    }
    if (kind !== 'scalar' && kind !== 'enum') throw new Error(`${schema.typeName} #${no} 的字段类型不支持`)
    const want = kind === 'enum' ? WireType.Varint : scalarWire(f.scalar!)
    // 数值列表可以 packed（长度分隔）；其余必须是字段本来的线上类型
    if (wt !== want && !(list && want !== WireType.LengthDelimited && wt === WireType.LengthDelimited)) throw new Error(`${schema.typeName} #${no} 的线上类型是 ${wt}，应为 ${want}`)
    r.skip(wt, no)
  }
  return out
}

/**
 * 批量统一控制的目标项目用哪套表单（发送边界用）：从传给 requestWrite 的项目对象上读 programCode（就是 app_code）。
 * 读不到、没给的按通用表单（新风 5 项必须全是 -1）；目标项目不是同一套表单的不发
 */
export function unifiedFormOfTargets(projects: readonly unknown[]): UnifiedForm {
  const forms = new Set<UnifiedForm>()
  for (const p of Array.isArray(projects) ? projects : []) {
    let code: unknown
    try { code = (p as { programCode?: unknown } | null)?.programCode } catch { code = undefined }
    forms.add(unifiedFormOf(code))
  }
  if (forms.size > 1) throw new ApiError('write_blocked', '所选项目的应用类型不同，不能用同一份指令下发，未下发')
  return [...forms][0] ?? 'general'
}

/**
 * 发送边界的枚举检查（http.ts requestWrite 在发出前调用，直接调 requestWrite 也绕不过）：
 * 把 body（Query 的 base64，只认规范写法）按该写接口的 schema 解码：所有枚举字段必须在枚举里；203 / 批量统一控制的运行模式只能是 0（不变）或界面可选的模式；
 * 新风 5 个字段（FRESH_203）只对目标项目是 app_code 12 的批量统一控制放开（form = 'air'），其余必须都是 -1；批量统一控制再按 checkUnifiedValues 和表单查。
 * body 缺失、不是字符串、为空、解不出来一律拒发；206 只认 BODY_206 的两种
 */
export function assertWriteBodyEnums(op: WriteOp, body: unknown, form: UnifiedForm = 'general'): void {
  const schema = WRITE_QUERY_SCHEMAS[op]
  if (!schema) throw new ApiError('write_blocked', `未登记的写操作：${op}`)
  if (typeof body !== 'string') throw new ApiError('write_blocked', '写请求体缺少 body，未下发')
  // 空 body：后端拒收（「body不能为空」），而且 proto3 解出来全是 0，任何写消息都不发
  if (!body) throw new ApiError('write_blocked', '写请求体为空，未下发')
  if (op === 'ctrl-206' && body !== BODY_206.off && body !== BODY_206.on) {
    throw new ApiError('write_blocked', `全部房间开关的请求体只能是 ${BODY_206.off}（关）或 ${BODY_206.on}（开），未下发`)
  }
  let decoded: Record<string, unknown>
  let bytes: Uint8Array
  let seen: Map<number, number>
  try {
    bytes = base64Decode(body)
    // 只认规范 base64（encodeMessage 的输出）：带空白、base64url、中间带填充的拼接串等，本地和后端可能解出不同的字节，一律拒发
    if (base64Encode(bytes) !== body) throw new Error('不是规范 base64')
    // 字节逐字段核对线上类型、未知字段、重复字段（本地解码器不看这些，后端的解码器可能和本地解出不一样的值）
    seen = scanWriteWire(schema, bytes)
    decoded = fromBinary(schema, bytes) as unknown as Record<string, unknown>
  } catch (e) {
    throw new ApiError('write_blocked', '写请求体无法按 proto 解码，未下发', { cause: e })
  }
  assertEnumsDefined(schema, decoded)
  if (op === 'ctrl-203' || op === 'unified-ctrls-send') {
    if (!isSendableMode(decoded.systemMode)) throw new ApiError('write_blocked', `运行模式 ${String(decoded.systemMode)} 不是可选的模式，未下发`)
    // 新风 5 项（#5–#9）必须每个都写在字节里、各出现一次：漏带的字段解出来是 0，和明确的「关新风机 / 湿度控制 / 低风速」分不出来，
    // 所以按字节查在不在（明确的 0 由 ctrl.ts 的 EXPLICIT_ZERO_FIELDS 显式写出；-1 和其他值本来就会写出）。
    // 线上类型不对、重复的字段已经在上面 scanWriteWire 里拒掉，所以「出现一次」就是「按 proto 的类型写了一次」
    const absent = FRESH_203.find((_k, i) => seen.get(FRESH_203_NO[i]) !== 1)
    if (absent) throw new ApiError('write_blocked', `统一控制字段 ${absent} 没有写进请求体（或重复），不控制新风必须显式传 -1，未下发`)
    // 新风 5 项只对「目标项目全是独立空气系统（app_code 12）的批量统一控制」放开；其余（单项目 203、其他应用类型、没给应用类型）必须全是 -1
    if (op === 'ctrl-203' || form !== 'air') {
      const bad = FRESH_203.find((k) => decoded[k] !== UNCHANGED)
      if (bad) throw new ApiError('write_blocked', `统一控制字段 ${bad} 为 ${String(decoded[bad])}，不控制新风必须显式传 -1，未下发`)
    }
    // 取值规则：批量按目标项目的表单查；单项目 203 没有界面用，按通用表单查（模式只能是通用表单的）
    const bad = checkUnifiedValues(decoded as unknown as UnifiedValues, op === 'ctrl-203' ? 'general' : form)
    if (bad) throw new ApiError('write_blocked', `${bad}，未下发`)
  }
}
