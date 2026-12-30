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
const LOGIN_ORIGIN = 'https://id.hyqubit.com'
const LOGIN_FLOW_PATH = '/identity/if/flow/hyq-account-login/'
const LOGIN_EXECUTOR = `${LOGIN_ORIGIN}/identity/api/v3/flows/executor/hyq-account-login/`
const TIMEOUT_MS = 20_000
const LOGIN_TIMEOUT_MS = 25_000
const MAX_LOGIN_REDIRECTS = 6
const CACHE_KEY = 'lastSnapshot'
const CACHE_VERSION = 7

class MissingCredentialsError extends Error {}

/** The SSO flow rejected the username/password or cannot complete automatically. */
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

/** Cookies are kept per host so the id.hyqubit.com session never leaks to ohmyai.hyqubit.com. */
type CookieJar = Map<string, Map<string, string>>

type SsoRequest = {
  method?: string
  headers?: Record<string, string>
  body?: string
}

function absorbCookies(jar: CookieJar, url: string, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const host = new URL(url).hostname
    let cookies = jar.get(host)
    if (!cookies) {
      cookies = new Map()
      jar.set(host, cookies)
    }
    cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
}

async function ssoFetch(
  jar: CookieJar,
  url: string,
  request: SsoRequest,
  signal: AbortSignal
): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...request.headers }
  const cookies = jar.get(new URL(url).hostname)
  if (cookies) {
    headers.Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
  let response: Response
  try {
    response = await fetch(url, {
      method: request.method ?? 'GET',
      headers,
      body: request.body,
      redirect: 'manual',
      signal
    })
  } catch (error) {
    const errorName =
      error !== null && typeof error === 'object' && 'name' in error ? String(error.name) : ''
    throw new ApiError(
      null,
      errorName === 'TimeoutError' || errorName === 'AbortError'
        ? '请求超时，请稍后重试'
        : '无法连接 HYQ 统一登录'
    )
  }
  absorbCookies(jar, url, response)
  return response
}

function loginUrl(raw: string, base: string): URL {
  const url = new URL(raw, base)
  if (
    url.protocol !== 'https:' ||
    (url.hostname !== 'ohmyai.hyqubit.com' && url.hostname !== 'id.hyqubit.com')
  ) {
    throw new ApiError(null, 'HYQ 登录跳转到了未知地址')
  }
  return url
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(parsed)) record[key] = value
      return record
    }
  } catch {
    // A non-JSON error page still carries its status.
  }
  return {}
}

async function followLoginRedirects(
  jar: CookieJar,
  response: Response,
  currentUrl: string,
  request: SsoRequest,
  signal: AbortSignal
): Promise<{ response: Response; url: string }> {
  let current = response
  let url = currentUrl
  for (let count = 0; count < MAX_LOGIN_REDIRECTS; count += 1) {
    if (current.status < 300 || current.status >= 400) break
    const location = current.headers.get('location')
    if (!location) throw new ApiError(current.status, '登录响应缺少跳转地址')
    const next = loginUrl(location, url)
    try {
      await current.body?.cancel()
    } catch {
      // A redirect body can already be consumed; the Location header is what matters.
    }
    current = await ssoFetch(jar, next.href, { ...request, method: 'GET', body: undefined }, signal)
    url = next.href
  }
  if (current.status >= 300 && current.status < 400) {
    throw new ApiError(current.status, '登录跳转次数过多')
  }
  return { response: current, url }
}

/** Signs in through HYQ's unified login (Authentik) flow, then reads the site's api_key. */
async function login(username: string, password: string): Promise<LoginAnswer> {
  const jar: CookieJar = new Map()
  const signal = AbortSignal.timeout(LOGIN_TIMEOUT_MS)

  const ssoStart = await ssoFetch(
    jar,
    `${API}/auth/sso/login`,
    { headers: { Accept: 'text/html' } },
    signal
  )
  const flowPage = await followLoginRedirects(
    jar,
    ssoStart,
    `${API}/auth/sso/login`,
    { headers: { Accept: 'text/html' } },
    signal
  )
  if (flowPage.response.status !== 200) {
    throw new ApiError(
      flowPage.response.status,
      `HYQ 统一登录返回 HTTP ${flowPage.response.status}`
    )
  }
  const flow = new URL(flowPage.url)
  if (flow.origin !== LOGIN_ORIGIN || flow.pathname !== LOGIN_FLOW_PATH) {
    throw new ApiError(null, 'HYQ 统一登录返回了未预期的页面')
  }
  const query = flow.search.slice(1)
  if (!query) throw new ApiError(null, 'HYQ 统一登录缺少流程参数')
  try {
    await flowPage.response.body?.cancel()
  } catch {
    // The flow page body is not needed.
  }

  const executor = `${LOGIN_EXECUTOR}?query=${encodeURIComponent(query)}`
  const challengeAnswer = await ssoFetch(jar, executor, {}, signal)
  const challenge = await readJson(challengeAnswer)
  if (challengeAnswer.status !== 200) {
    throw new ApiError(
      challengeAnswer.status,
      `HYQ 统一登录返回 HTTP ${challengeAnswer.status}`
    )
  }
  if (challenge.component === 'ak-stage-access-denied') {
    throw new AuthError('当前账号无法访问 HYQ AI')
  }
  if (challenge.component !== 'ak-stage-identification') {
    throw new ApiError(null, 'HYQ 统一登录流程已变化，请稍后重试')
  }
  if (challenge.password_fields === false) {
    throw new AuthError('该账号未开通密码登录，请在浏览器中使用飞书登录')
  }

  const submitted = await ssoFetch(
    jar,
    executor,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: LOGIN_ORIGIN,
        Referer: flow.href,
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: JSON.stringify({
        component: 'ak-stage-identification',
        uid_field: username,
        password
      })
    },
    signal
  )
  const resultAnswer = await followLoginRedirects(
    jar,
    submitted,
    executor,
    {
      headers: {
        Referer: flow.href,
        'X-Requested-With': 'XMLHttpRequest'
      }
    },
    signal
  )
  if (resultAnswer.response.status !== 200) {
    throw new ApiError(
      resultAnswer.response.status,
      `HYQ 统一登录返回 HTTP ${resultAnswer.response.status}`
    )
  }
  const result = await readJson(resultAnswer.response)
  const errors = result.response_errors
  if (
    errors !== null &&
    typeof errors === 'object' &&
    !Array.isArray(errors) &&
    Object.keys(errors).length > 0
  ) {
    throw new AuthError('账号或密码错误')
  }
  if (result.component === 'ak-stage-authenticator-validate') {
    throw new AuthError('该账号启用了二次验证，无法在面板自动登录')
  }
  if (result.component === 'ak-stage-access-denied') {
    throw new AuthError('当前账号无法访问 HYQ AI')
  }
  if (result.component !== 'xak-flow-redirect' || typeof result.to !== 'string' || !result.to) {
    throw new ApiError(null, 'HYQ 统一登录返回了未预期的结果')
  }

  const authorize = loginUrl(result.to, LOGIN_ORIGIN)
  if (authorize.origin !== LOGIN_ORIGIN) {
    throw new ApiError(null, 'HYQ 登录跳转到了未知地址')
  }
  const authorizeStart = await ssoFetch(
    jar,
    authorize.href,
    { headers: { Accept: 'text/html' } },
    signal
  )
  const landed = await followLoginRedirects(
    jar,
    authorizeStart,
    authorize.href,
    { headers: { Accept: 'text/html' } },
    signal
  )
  try {
    await landed.response.body?.cancel()
  } catch {
    // The landing page body is not needed; /auth/me verifies the session.
  }

  const meAnswer = await ssoFetch(
    jar,
    `${API}/auth/me`,
    { headers: { Accept: 'application/json' } },
    signal
  )
  const me = await readJson(meAnswer)
  if (meAnswer.status !== 200 || me.authenticated !== true) {
    throw new ApiError(
      meAnswer.status === 200 ? null : meAnswer.status,
      'HYQ 统一登录未完成，请重试'
    )
  }
  const key = me.api_key
  if (typeof key !== 'string' || !key) {
    throw new ApiError(meAnswer.status, '登录响应缺少 api_key')
  }
  const siteName = typeof me.username === 'string' ? me.username.trim() : ''
  return { key, username: siteName || username }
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
  const [account, monthUsage, todayBoard, weekBoard, monthBoard] = await Promise.all([
    authedGet(orca, session, '/account'),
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
