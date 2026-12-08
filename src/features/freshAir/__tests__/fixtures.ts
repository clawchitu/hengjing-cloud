// 真实回包夹具：docs/api/实测记录-1125-新风天气.md（11/25 07:45–07:48 测试服只读摸底）里的 base64 原文，一字不改（R210_260911001 除外，见它的注释）
import { encodeMessage } from '@/api/ctrl'
import * as pb from '@/api/gen/ctrl200_pb.js'

/** 260911001（app_code 12）202：1 台设备 id 1514027092，filter_life 100、filter_life_p 1、running_mode 制热、is_connected true */
export const R202_260911001 = 'ChYI1PD40QVAFEhkUAFiBuWItueDrXgB'
/** 240829001（app_code 1）202：id 9326461980，running_mode 除湿、running_time 1 */
export const R202_240829001 = 'ChgInIia3yJAFEhkUAFiBumZpOa5v2gBeAE='
/** 260911001 读 210 的 Query（device_id = 1514027092） */
export const Q210_260911001 = 'CNTw+NEF'
/** 260911001 读 210：TXFS500，control_type 缺省 0，dew_point 13.0，humidity_set -1，wind_speed 2，switch 缺省 0，can_change 缺省 false。旧格式（dew_point、humidity_set 是 float）的实测原文，现在必须解不出来 */
export const R210_260911001_OLD = 'CNTw+NEFEgdUWEZTNTAwJQAAUEEtAACAvzAC'
/** 240829001 读 210 的 Query（device_id = 9326461980） */
export const Q210_240829001 = 'CJyImt8i'
/** 240829001 读 210：只有 #2 =「该软件类型不支持此控制」 */
export const R210_240829001 = 'EiHor6Xova/ku7bnsbvlnovkuI3mlK/mjIHmraTmjqfliLY='
export const ID_260911001 = 1514027092
export const ID_240829001 = 9326461980
/** 同一份读数按 12/8 新格式（SetData）合成，不是实测原文，min / max 是假设值；保留它是因为湿度 -1 的情形 12/8 的真实回包（src/api/__tests__/live1208.ts）里没有 */
export const R210_260911001 = encodeMessage(pb.RunningCtrlGetReplySchema, {
  id: ID_260911001, name: 'TXFS500', dewPoint: { value: 13, min: 8, max: 16 }, humiditySet: { value: -1, min: 35, max: 70 }, windSpeed: 2,
})
