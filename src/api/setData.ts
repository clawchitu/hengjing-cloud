// 200 的 set_temp / set_humi / wind_speed、210 的 dew_point / humidity_set 在线上是嵌套消息 SetData { value, min, max, … }
// （12/8 新版 ctrlcb.proto）。这里只取 value；
// 200 set_temp 的 min / max 由 src/features/thermostat/model.ts 的 roomTempRange 取；allow_auto 不用。

/**
 * SetData → 当前值：
 * - 整个 SetData 缺失（控制屏没给这一项）→ undefined，按「没有这项数据」处理，不能读成 0；
 * - SetData 在、value 为 0：proto3 不编码 value，解码出来是 0，是真实的 0。
 * 参数类型是 unknown：不是对象（例如旧格式的裸数值）也按没有数据处理
 */
export function setDataValue(d: unknown): number | undefined {
  if (!d || typeof d !== 'object') return undefined
  const v = (d as { value?: unknown }).value ?? 0
  return typeof v === 'number' ? v : undefined
}
