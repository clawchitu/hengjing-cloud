// 记住密码（plan-v2 4.4 做法 B，负责人 12/9 定）：页面自己保存账号和密码，任何浏览器下次打开登录页都已填好。
//
// 存在哪里：
// - localStorage `hjc-remember-account`：账号名（存在 = 上次勾了「记住密码」）；`hjc-remember-at`：保存时间（毫秒）。
// - IndexedDB 库 `hjc-remember`（表 secret，只有一行）：{ account, at, key, iv, ct }。
//   key 是 Web Crypto 生成的 AES-GCM 256 位密钥，**不可导出**（脚本拿不到密钥原文，只能让浏览器用它加解密）；
//   ct 是密码的密文，账号名作为附加认证数据（密文换到别的账号名下解不开）。每次保存都换新密钥和新 IV。
// 密码明文不写任何存储、不进日志；在内存里的时候登记到脱敏名单（errors.ts registerSecrets，和令牌一样 8 个字符以上才替换）。
//
// 防什么：存储里不是明文——别人翻浏览器存储（开发者工具里看、在存储文件里搜）看不到、搜不到密码。
// 不防什么：同一个网站上的恶意脚本（它一样能调用解密）；能打开这台电脑上这个浏览器的人（打开登录页密码就填好了）；
// 能把整个浏览器资料目录拷走的人（密钥和密文都在里面，「不可导出」只限制网页脚本）。
// 所以配套限制：默认不勾、30 天过期、取消勾选立刻清、修改密码成功后清、登录失败不存。退出登录不清。
// 存储或加密接口不可用：不报错、不影响登录，退回只记账号名。
import { registerSecrets } from '../../api/errors'

export const REMEMBER_KEY = 'hjc-remember-account'
export const REMEMBER_AT_KEY = 'hjc-remember-at'
export const REMEMBER_DB = 'hjc-remember'
export const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 保存时间比现在还晚这么多，按无效处理（本机时钟被改过） */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000
/**
 * 浏览器存储一直不应答时最多等这么久，免得后面的保存 / 清除永远排不上。
 * 给得宽：浏览器刚启动时第一次打开 IndexedDB 可能要几秒，等不到就放弃的话密码就没存上（页面不等它，登录不受影响）
 */
const IDB_TIMEOUT_MS = 15_000
const STORE = 'secret'
const ROW = 'current'

interface SecretRow { v: 1; account: string; at: number; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }

const fresh = (at: unknown, now: number): at is number =>
  typeof at === 'number' && Number.isFinite(at) && at <= now + CLOCK_SKEW_MS && now - at <= REMEMBER_TTL_MS

// 当前在内存里的记住的密码（刚解出来填进登录框的、正在保存的）：报错文案、日志里出现原文会被换成 ***
let heldLoaded = ''
let heldSaving: string[] = []
registerSecrets(() => [heldLoaded, ...heldSaving])

/** 登录页离开时调用：不再把解出来的密码留在内存名单里（正在保存的那份等保存做完自己撤） */
export function forgetRememberedSecret(): void { heldLoaded = '' }

// 每次保存、清除都加一：排在后面的读取 / 保存发现自己已经过时就作废（比如刚去掉勾，之前发起的读取不能再把密码填回去）
let gen = 0
// 对 IndexedDB 的操作排队，一个做完再做下一个，保证「保存之后清除」最后一定是清掉的
let tail: Promise<unknown> = Promise.resolve()
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = tail.then(fn, fn)
  tail = p.catch(() => undefined)
  return p
}

class TimeoutError extends Error {}
/** 浏览器的存储 / 加密调用一直不返回时，到点按失败处理，让队列里后面的操作（尤其是清除）能接着做 */
function limit<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError('timeout')), IDB_TIMEOUT_MS)
    p.then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

/** 只给测试用：等排队中的保存 / 读取 / 清除都做完 */
export function __settleRememberForTests(): Promise<void> { return enqueue(async () => undefined) }

const idb = (): IDBFactory | undefined => { try { return globalThis.indexedDB ?? undefined } catch { return undefined } }
const subtle = (): SubtleCrypto | undefined => { try { return globalThis.crypto?.subtle ?? undefined } catch { return undefined } }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const f = idb()
    if (!f) return reject(new Error('indexedDB unavailable'))
    let late = false
    const timer = setTimeout(() => { late = true; reject(new TimeoutError('indexedDB timeout')) }, IDB_TIMEOUT_MS)
    const req = f.open(REMEMBER_DB, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE) }
    req.onsuccess = () => {
      clearTimeout(timer)
      const db = req.result
      // 超时之后才打开的连接马上关掉；别的标签页要删库时也让路
      if (late) return db.close()
      db.onversionchange = () => db.close()
      resolve(db)
    }
    req.onerror = () => { clearTimeout(timer); reject(req.error ?? new Error('indexedDB open failed')) }
    req.onblocked = () => { clearTimeout(timer); reject(new Error('indexedDB blocked')) }
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await limit(new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('indexedDB transaction failed'))
    }))
  } finally { db.close() }
}

/** 整个库删掉（密钥和密文一起）。没有库、存储不可用都算完成，不抛错 */
function dropDb(): Promise<void> {
  return new Promise((resolve) => {
    const f = idb()
    if (!f) return resolve()
    const timer = setTimeout(resolve, IDB_TIMEOUT_MS)
    const done = () => { clearTimeout(timer); resolve() }
    try {
      const req = f.deleteDatabase(REMEMBER_DB)
      // blocked：别的标签页还开着连接，它们关掉后浏览器会接着删，这里不等
      req.onsuccess = req.onerror = req.onblocked = done
    } catch { done() }
  })
}

/**
 * 清掉记住的账号和密码：去掉勾、不勾登录成功、修改密码成功、过期时调用。
 * localStorage 当场清；IndexedDB 排队删（返回的 Promise 在删完后完成，调用方可以不等）。任何情况下不抛错。
 */
export function clearRemembered(): Promise<void> {
  gen++
  heldLoaded = ''
  try { localStorage.removeItem(REMEMBER_KEY); localStorage.removeItem(REMEMBER_AT_KEY) } catch { /* 存储不可用 */ }
  return enqueue(dropDb)
}

/**
 * 上次记住的账号名（同步，登录页首屏就要用）。没有、过期（30 天）、时间无效 → 清干净并返回空。
 * 老版本（做法 A）只存了账号名、没有时间：按「记了账号、没有密码」处理，从现在开始算 30 天。
 */
export function readRemembered(now = Date.now()): string {
  let account = ''
  let at: string | null = null
  try { account = localStorage.getItem(REMEMBER_KEY) ?? ''; at = localStorage.getItem(REMEMBER_AT_KEY) } catch { return '' }
  if (!account) { void clearRemembered(); return '' }
  if (at === null) {
    try { localStorage.setItem(REMEMBER_AT_KEY, String(now)) } catch { /* 存储不可用 */ }
    return account
  }
  if (!/^\d+$/.test(at) || !fresh(Number(at), now)) { void clearRemembered(); return '' }
  return account
}

/** localStorage 里记的还是不是这一次保存写的（别的标签页可能已经清掉或换了账号；每个标签页的 gen 各算各的，管不到） */
function stillMine(account: string, now: number): boolean {
  try { return localStorage.getItem(REMEMBER_KEY) === account && localStorage.getItem(REMEMBER_AT_KEY) === String(now) } catch { return false }
}
const sameAccount = (account: string): boolean => { try { return localStorage.getItem(REMEMBER_KEY) === account } catch { return false } }
const nothingRemembered = (): boolean => { try { return !localStorage.getItem(REMEMBER_KEY) } catch { return true } }

const bytes = (s: string) => new TextEncoder().encode(s)
const algo = (iv: Uint8Array<ArrayBuffer>, account: string): AesGcmParams => ({ name: 'AES-GCM', iv, additionalData: bytes(account) })

/**
 * 登录成功且勾了「记住密码」后调用：记账号名和时间，密码加密后存 IndexedDB。
 * 返回密码有没有存上；存不上（没有加密接口、没有 IndexedDB、写入失败）就只记账号名，不抛错。调用方不用等它。
 */
export function rememberLogin(account: string, password: string, now = Date.now()): Promise<boolean> {
  if (!account) return Promise.resolve(false)
  const g = ++gen
  try {
    localStorage.setItem(REMEMBER_KEY, account)
    localStorage.setItem(REMEMBER_AT_KEY, String(now))
  } catch {
    // 连账号名都记不了：这次不记，旧的也清掉
    return clearRemembered().then(() => false)
  }
  if (!password) return enqueue(dropDb).then(() => false)
  heldSaving = [...heldSaving, password]
  return enqueue(async () => {
    try {
      if (g !== gen) return false
      const s = subtle()
      if (!s || !idb()) throw new Error('unavailable')
      const key = await limit(s.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = await limit(s.encrypt(algo(iv, account), key, bytes(password)))
      // 这期间本标签页清过 / 又存过，或别的标签页清掉、换了账号：这次不写
      if (g !== gen || !stillMine(account, now)) return false
      const row: SecretRow = { v: 1, account, at: now, key, iv, ct }
      await withStore('readwrite', (st) => st.put(row, ROW))
      // 写库的这一小会儿里别的标签页去掉了勾：把刚写的删掉
      if (nothingRemembered()) { await dropDb(); return false }
      return true
    } catch {
      // 存不上：库里不能留着上一次（可能是别的账号）的密码
      await dropDb()
      return false
    } finally {
      const at = heldSaving.indexOf(password)
      if (at >= 0) heldSaving = heldSaving.filter((_, k) => k !== at)
    }
  })
}

const tag = (x: unknown) => Object.prototype.toString.call(x)
const isRow = (r: unknown): r is SecretRow => {
  const x = r as Partial<SecretRow> | null
  return !!x && typeof x === 'object' && x.v === 1 && typeof x.account === 'string' && typeof x.at === 'number'
    && tag(x.key) === '[object CryptoKey]' && tag(x.iv) === '[object Uint8Array]' && tag(x.ct) === '[object ArrayBuffer]'
}

/**
 * 读出记住的密码，给登录页预填。account 是 readRemembered() 读到的账号名。
 * 没存过、账号对不上、过期、解不开、存储或加密接口不可用 → 返回空字符串，不抛错。
 * 库里的东西确定不能用（形状不对、账号对不上、过期、解不开）才删；只是这一次读不出来不删。
 */
export function loadRememberedPassword(account: string, now = Date.now()): Promise<string> {
  if (!account) return Promise.resolve('')
  const g = gen
  return enqueue(async () => {
    const s = subtle()
    if (g !== gen || !s || !idb()) return ''
    let row: unknown
    // 这一次读不出来（存储临时打不开、超时）：这次不填，存着的不动，下次打开再读
    try { row = await withStore<unknown>('readonly', (st) => st.get(ROW)) } catch { return '' }
    // 没存过密码（老版本的数据、上次没存上）也删库：不留空库
    if (!isRow(row) || row.account !== account || !fresh(row.at, now)) { await dropDb(); return '' }
    let password: string
    try {
      password = new TextDecoder().decode(await limit(s.decrypt(algo(row.iv, account), row.key, row.ct)))
    } catch (e) {
      // 解不开（密文或账号名被改过）：删掉。只是超时不删
      if (!(e instanceof TimeoutError)) await dropDb()
      return ''
    }
    // 解密的这一小会儿里本标签页清过，或别的标签页去掉了勾、换了账号（它们的 gen 这里看不到，所以再看一眼 localStorage）：不给
    if (g !== gen || !sameAccount(account)) return ''
    heldLoaded = password
    return password
  })
}

/** 刚去掉勾时在勾选框同一行显示一次 */
export const REMEMBER_OFF_HINT = '已不再记住'
