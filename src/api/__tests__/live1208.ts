// 12/8 测试服只读回包的 base64 原文（新格式，含每 76 字符的换行）。房间名是「房间11」这类编号，设备名是型号，没有客户信息。
/** 240829001（app_code 1）的 200：3 个房间；都没有 #7 set_humi，SetData 都没有 #4 allow_auto；房间13 的 wind_speed 只有 min / max（value 是真实的 0） */
export const LIVE_200_240829001 = 'CnkI7rn0wQESCOaIv+mXtDExHQAAsEElAABwQi1mZl5BMg8NAADQQRUAAKBBHQAA4EFCDw0AAKBA\nFQAAgD8dAACgQGgBeg4KBumjjuebmBgBIAEoAXoTCgnpobbovpDlsIQQARgBIAEoAXoMCgblnLDl\nhrcQAyABgAEBCnAIg+3q1yMSCOaIv+mXtDEzHWZmnkElAACgQC0zM6fBMg8NAADgQRUAAKBBHQAA\n4EFCChUAAIA/HQAAoEBIAXoMCgbpo47nm5gYASABehEKCemhtui+kOWwhBABGAEgAXoMCgblnLDl\nhrcQAyABgAEBCnEIwMrFqCQSCOaIv+mXtDEyHc3MrEElAABgQi0AAEhBMg8NAADEQRUAAKBBHQAA\n4EFCDw0AAEBAFQAAgD8dAACgQHoMCgbpo47nm5gYASABeg8KCemhtui+kOWwhBABIAF6DAoG5Zyw\n5Ya3EAMgAYABAQ==\n'
/** 260911001（app_code 12）的 210：没有 #6 wind_speed、#7 switch（proto3 的 0：低、关） */
export const LIVE_210_260911001 = 'CNTw+NEFEgdUWEZTNTAwGAEiDw0AAFBBFQAAUEEdAACQQSoPDQAAXEIVAAA0Qh0AAHBCQAE=\n'
/** 240829001 的 210：只有 #2「该软件类型不支持此控制」 */
export const LIVE_210_240829001 = 'EiHor6Xova/ku7bnsbvlnovkuI3mlK/mjIHmraTmjqfliLY=\n'
