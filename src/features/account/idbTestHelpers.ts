// 只给测试用：直接看「记住密码」在 IndexedDB 里存了什么（不经过 remember.ts）。
import { REMEMBER_DB } from './remember'

export interface RawRow { v: number; account: string; at: number; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(REMEMBER_DB, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore('secret') }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction('secret', mode)
      const req = run(t.objectStore('secret'))
      t.oncomplete = () => resolve(req.result)
      t.onerror = t.onabort = () => reject(t.error)
    })
  } finally { db.close() }
}
/** 库里那一行；没有返回 undefined */
export async function rawRow(): Promise<RawRow | undefined> {
  // 没有库就不去打开（打开会顺手建一个空库，干扰「库已删掉」的断言）
  if (!(await hasRememberDb())) return undefined
  return tx<RawRow | undefined>('readonly', (s) => s.get('current'))
}
/** 改写库里那一行（构造过期、被改坏的数据） */
export const putRawRow = (row: unknown) => tx('readwrite', (s) => s.put(row, 'current'))
/** 有没有这个库（不会顺手建库） */
export async function hasRememberDb(): Promise<boolean> {
  return (await indexedDB.databases()).some((d) => d.name === REMEMBER_DB)
}
/** 库里所有能读成文字的内容：用来断言里面没有明文密码 */
export async function rawText(): Promise<string> {
  const row = await rawRow()
  if (!row) return ''
  const latin = (b: ArrayBuffer | Uint8Array) => String.fromCharCode(...new Uint8Array(b instanceof ArrayBuffer ? b : b.buffer))
  return JSON.stringify({ ...row, key: undefined, iv: latin(row.iv), ct: latin(row.ct) }) + new TextDecoder().decode(row.ct)
}
