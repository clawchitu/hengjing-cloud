/** 毫秒 → 北京时间 YYYY-MM-DD HH:mm:ss */
export const bjTime = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
