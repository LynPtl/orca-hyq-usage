// The plugin's worker: every HTTP call to HYQ AI happens here (panels have no network).
// The api_key lives in this process's memory only; username/password live in orca.secrets
// (secrets:own) and are never logged or returned to the panel.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildSnapshot,
  dateWindow,
  isSnapshot,
  reportStart,
  type UsageResult,
  type UsageSnapshot
} from './model'

const ORIGIN = 'https://ohmyai.hyqubit.com'
const API = `${ORIGIN}/api`
const TIMEOUT_MS = 20_000
const CACHE_KEY = 'lastSnapshot'
const CACHE_VERSION = 7

class MissingCredentialsError extends Error {}

/** The login endpoint itself rejected the stored username/password with 401. */
class AuthError extends Error {}

class ApiError extends Error {
  readonly status: number | null
  constructor(status: number | null, message: string) {
    super(message)
    this.status = status
  }
}

type HttpAnswer = {
  status: number
  ok: boolean
  json: Record<string, unknown>
  text: string
}

async function httpJson(
  path: string,
  options: { method?: string; body?: unknown; key?: string } = {}
): Promise<HttpAnswer> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.key) headers.Authorization = `Bearer ${options.key}`

  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    const errorName =
      error !== null && typeof error === 'object' && 'name' in error ? String(error.name) : ''
    throw new ApiError(
      null,
      errorName === 'TimeoutError' || errorName === 'AbortError'
        ? '请求超时，请稍后重试'
        : '无法连接 ohmyai.hyqubit.com'
    )
  }

  const text = await response.text()
  let json: Record<string, unknown> = {}
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) json[key] = value
      }
    } catch {
      // A non-JSON error page still carries its status.
    }
  }
  return { status: response.status, ok: response.ok, json, text }
}

function failureMessage(answer: HttpAnswer): string {
  const error = answer.json.error
  if (typeof error === 'string' && error.trim()) return error.trim()
  const detail = answer.json.detail
  if (typeof detail === 'string' && detail.trim()) return detail.trim()
  return `请求失败（HTTP ${answer.status}）`
}

type LoginAnswer = { key: string; username: string }

async function login(username: string, password: string): Promise<LoginAnswer> {
  const answer = await httpJson('/auth/login', {
    method: 'POST',
    body: { username, password }
  })
  if (answer.status === 401) throw new AuthError('账号或密码错误')
  if (!answer.ok) throw new ApiError(answer.status, failureMessage(answer))
  const key = answer.json.api_key
  if (typeof key !== 'string' || !key) throw new ApiError(answer.status, '登录响应缺少 api_key')
  // The leaderboard is keyed by username; take it from the login answer, not the typed one.
  const siteName = answer.json.username
  return {
    key,
    username: typeof siteName === 'string' && siteName.trim() ? siteName.trim() : username
  }
}

/** One worker instance's sign-in state; a 401 anywhere drops it. */
type Session = {
  apiKey: string | null
  username: string | null
  pendingLogin: Promise<string> | null
}

async function storedCredentials(
  orca: OrcaWorkerApi
): Promise<{ username: string; password: string } | null> {
  const username = await orca.secrets.get('username')
  const password = await orca.secrets.get('password')
  return username && password ? { username, password } : null
}

/** Logs in with the stored secrets, sharing one attempt between concurrent calls. */
function refreshLogin(orca: OrcaWorkerApi, session: Session): Promise<string> {
  if (session.pendingLogin) return session.pendingLogin
  const attempt = (async () => {
    const credentials = await storedCredentials(orca)
    if (!credentials) throw new MissingCredentialsError('未保存账号和密码')
    const answer = await login(credentials.username, credentials.password)
    session.apiKey = answer.key
    session.username = answer.username
    return answer.key
  })()
  session.pendingLogin = attempt
  const clear = (): void => {
    if (session.pendingLogin === attempt) session.pendingLogin = null
  }
  attempt.then(clear, clear)
  return attempt
}

async function authedGet(orca: OrcaWorkerApi, session: Session, path: string): Promise<unknown> {
  let key = session.apiKey ?? (await refreshLogin(orca, session))
  let answer = await httpJson(path, { key })
  if (answer.status === 401) {
    if (session.apiKey === key) session.apiKey = null
    key = session.apiKey ?? (await refreshLogin(orca, session))
    answer = await httpJson(path, { key })
  }
  if (answer.status === 401) throw new AuthError('登录已失效，请重新填写账号和密码')
  if (!answer.ok) throw new ApiError(answer.status, failureMessage(answer))
  return answer.json
}

/** Month-to-date window for the usage report, which takes ISO instants rather than dates. */
function usageRange(startDate: string, now: number): string {
  const startAt = new Date(`${startDate}T00:00:00+08:00`).toISOString()
  const endAt = new Date(now).toISOString()
  return `start_at=${encodeURIComponent(startAt)}&end_at=${encodeURIComponent(endAt)}`
}

async function collectUsage(orca: OrcaWorkerApi, session: Session): Promise<UsageSnapshot> {
  const now = Date.now()
  const window = dateWindow(now)
  const [account, todayStats, monthStats, monthUsage, todayBoard, weekBoard, monthBoard] =
    await Promise.all([
      authedGet(orca, session, '/account'),
      authedGet(orca, session, `/logs/stats?start_date=${window.today}&end_date=${window.today}`),
      authedGet(
        orca,
        session,
        `/logs/stats?start_date=${window.monthStart}&end_date=${window.today}`
      ),
      authedGet(orca, session, `/analytics/console/usage?${usageRange(reportStart(window), now)}`),
      authedGet(orca, session, '/leaderboard?days=1'),
      authedGet(
        orca,
        session,
        `/leaderboard?start_date=${window.weekStart}&end_date=${window.today}`
      ),
      authedGet(
        orca,
        session,
        `/leaderboard?start_date=${window.monthStart}&end_date=${window.today}`
      )
    ])
  const username = session.username ?? (await orca.secrets.get('username')) ?? undefined
  return buildSnapshot({
    now,
    account,
    todayStats,
    monthStats,
    monthUsage,
    leaderboard: todayBoard,
    weekLeaderboard: weekBoard,
    monthLeaderboard: monthBoard,
    username
  })
}

async function readCache(orca: OrcaWorkerApi): Promise<UsageSnapshot | null> {
  try {
    const stored = await orca.storage.get(CACHE_KEY)
    if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
      // `stored` was checked to be a non-array object above; the cache is our own shape.
      const record = stored as Record<string, unknown>
      if (record.version === CACHE_VERSION && isSnapshot(record.snapshot)) return record.snapshot
    }
  } catch {
    // The cache is only there to soften a failed refresh.
  }
  return null
}

async function writeCache(orca: OrcaWorkerApi, snapshot: UsageSnapshot): Promise<void> {
  try {
    await orca.storage.set(CACHE_KEY, { version: CACHE_VERSION, snapshot })
  } catch {
    // Same: a failed cache write must not fail the refresh.
  }
}

async function outcome(
  orca: OrcaWorkerApi,
  session: Session,
  work: () => Promise<UsageSnapshot>
): Promise<UsageResult> {
  try {
    const snapshot = await work()
    await writeCache(orca, snapshot)
    return { kind: 'ok', snapshot }
  } catch (error) {
    if (error instanceof MissingCredentialsError) return { kind: 'needs_credentials' }
    if (error instanceof AuthError) return { kind: 'needs_credentials', message: error.message }
    const failure: Extract<UsageResult, { kind: 'error' }> = {
      kind: 'error',
      status: error instanceof ApiError ? error.status : null,
      message: error instanceof Error && error.message ? error.message : '读取用量失败'
    }
    const stale = await readCache(orca)
    if (stale) failure.stale = stale
    return failure
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const session: Session = { apiKey: null, username: null, pendingLogin: null }
  orca.panels.handle('usage.get', () => outcome(orca, session, () => collectUsage(orca, session)))

  orca.panels.handle('usage.clearCredentials', async (): Promise<UsageResult> => {
    session.apiKey = null
    session.username = null
    session.pendingLogin = null
    await orca.secrets.delete('username')
    await orca.secrets.delete('password')
    return { kind: 'needs_credentials' }
  })

  orca.panels.handle('usage.saveCredentials', async ({ username, password }): Promise<UsageResult> => {
    const name = typeof username === 'string' ? username.trim() : ''
    const secret = typeof password === 'string' ? password : ''
    if (!name || !secret) {
      return { kind: 'needs_credentials', message: '请输入用户名和密码' }
    }
    return outcome(orca, session, async () => {
      // Only persist credentials the site accepted.
      const answer = await login(name, secret)
      session.apiKey = answer.key
      session.username = answer.username
      session.pendingLogin = null
      await orca.secrets.set('username', name)
      await orca.secrets.set('password', secret)
      return collectUsage(orca, session)
    })
  })
}
