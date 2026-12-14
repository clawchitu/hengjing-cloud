// 200 / 210 测试数据：测试里照旧写扁平的数值，编码或传给比对函数前用 flat200 / flat210 换成线上的嵌套消息 SetData。
// 没写的字段保持缺失（= 控制屏没给这一项），不补 0。

export const sd = (value: number) => ({ value, min: 0, max: 0 })

type Flat<T, K extends string> = { [P in keyof T]: P extends K ? (T[P] extends number ? ReturnType<typeof sd> : T[P]) : T[P] }
const nest = (o: object, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keys.includes(k) && typeof v === 'number' ? sd(v) : v]))

/** 200 的一个房间：setTemp、setHumi、windSpeed */
export const flat200 = <T extends object>(room: T) => nest(room, ['setTemp', 'setHumi', 'windSpeed']) as Flat<T, 'setTemp' | 'setHumi' | 'windSpeed'>
/** 210：dewPoint、humiditySet（风速仍是数值） */
export const flat210 = <T extends object>(reply: T) => nest(reply, ['dewPoint', 'humiditySet']) as Flat<T, 'dewPoint' | 'humiditySet'>

/** 203 里不控制新风：#5–#9 都是 -1 */
export const KEEP_FRESH = { freshDehumidifierSwitch: -1, controlType: -1, dewPoint: -1, humiditySet: -1, windSpeed: -1 }
