// Runs src/worker.ts's activate(orca) over a mock host, with `fetch` stubbed: no network.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { dateWindow, reportStart, type UsageSnapshot } from './model'
import { sampleSnapshot } from './sample'

const ORIGIN = 'https://ohmyai.hyqubit.com'
const PASSWORD = 'S3cret-pw-123'

type FetchCall = { url: string; init: RequestInit | undefined }

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function stubFetch(handler: (url: string, init: RequestInit | undefined) => Response): {
  calls: FetchCall[]
  restore: () => void
} {
  const calls: FetchCall[] = []
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = previous
    }
  }
}

function headerOf(call: FetchCall | undefined, name: string): string | null {
  const headers = call?.init?.headers
  if (!headers) return null
  if (headers instanceof Headers) return headers.get(name)
  if (Array.isArray(headers)) return null
  const value = headers[name]
  return typeof value === 'string' ? value : null
}

const ID_ORIGIN = 'https://id.hyqubit.com'
const SSO_URL = `${ORIGIN}/api/auth/sso/login`
const AUTHORIZE_URL = `${ID_ORIGIN}/identity/application/o/authorize/`
const FLOW_URL = `${ID_ORIGIN}/identity/if/flow/hyq-account-login/`
const EXECUTOR_URL = `${ID_ORIGIN}/identity/api/v3/flows/executor/hyq-account-login/`
const CALLBACK_URL = `${ORIGIN}/api/auth/sso/callback`

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { location, ...headers } })
}

/** Answers the site's SSO flow and data endpoints, without network. */
function createFakeSite(options: {
  password?: string
  username?: string
  nextKey?: () => string
  mfa?: boolean
  data?: (url: string, init: RequestInit | undefined) => Response | null
} = {}): (url: string, init: RequestInit | undefined) => Response {
  const password = options.password ?? PASSWORD
  const username = options.username ?? 'fengkewei'
  let logins = 0
  let stage: 'idle' | 'password-ok' | 'authed' = 'idle'
  let executorGets = 0
  let redirectsLeft = 0
  let currentKey = ''

  return (url, init) => {
    const method = init?.method ?? 'GET'
    if (url === SSO_URL) {
      logins += 1
      stage = 'idle'
      executorGets = 0
      redirectsLeft = 0
      currentKey = options.nextKey ? options.nextKey() : `sk-${logins}`
      return redirect(`${AUTHORIZE_URL}?client_id=hyq-ohmyai&state=test-state`, {
        'set-cookie': 'session=sso-state; Path=/; HttpOnly; Secure; SameSite=Lax'
      })
    }
    if (url.startsWith(AUTHORIZE_URL)) {
      if (stage === 'password-ok') {
        return redirect(`${CALLBACK_URL}?code=test-code&state=test-state`)
      }
      return redirect(`${FLOW_URL}?response_type=code&client_id=hyq-ohmyai&state=test-state`, {
        'set-cookie': 'authentik_session=flow-session; Path=/identity/; HttpOnly; Secure; SameSite=None'
      })
    }
    if (url.startsWith(FLOW_URL)) {
      return new Response('<html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    }
    if (url.startsWith(EXECUTOR_URL)) {
      if (method === 'POST') {
        const body: unknown = JSON.parse(String(init?.body))
        if (
          body === null ||
          typeof body !== 'object' ||
          !('component' in body) ||
          body.component !== 'ak-stage-identification' ||
          !('uid_field' in body) ||
          body.uid_field !== username ||
          !('password' in body) ||
          body.password !== password
        ) {
          return jsonResponse({
            component: 'ak-stage-identification',
            response_errors: { non_field_errors: [{ string: 'Failed to authenticate.' }] }
          })
        }
        if (options.mfa) {
          return jsonResponse({
            component: 'ak-stage-authenticator-validate',
            device_challenges: []
          })
        }
        stage = 'password-ok'
        redirectsLeft = 2
        return redirect(url)
      }
      executorGets += 1
      if (stage === 'password-ok') {
        if (redirectsLeft > 0) {
          redirectsLeft -= 1
          return redirect(url)
        }
        return jsonResponse({ component: 'xak-flow-redirect', to: AUTHORIZE_URL })
      }
      return jsonResponse({
        component: 'ak-stage-identification',
        password_fields: true,
        attempts: executorGets
      })
    }
    if (url.startsWith(CALLBACK_URL)) {
      if (headerOf({ url, init }, 'Cookie')?.includes('session=sso-state')) {
        stage = 'authed'
        return redirect(`${ORIGIN}/`, {
          'set-cookie': 'session=logged-in; Path=/; HttpOnly; Secure; SameSite=Lax'
        })
      }
      return jsonResponse({ error: 'bad state' }, 400)
    }
    if (url === `${ORIGIN}/`) {
      return new Response('<html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    }
    if (url === `${ORIGIN}/api/auth/me`) {
      if (stage === 'authed' && headerOf({ url, init }, 'Cookie')?.includes('session=logged-in')) {
        return jsonResponse({ authenticated: true, username, api_key: currentKey })
      }
      return jsonResponse({ authenticated: false, error: 'Not logged in' }, 401)
    }
    const custom = options.data?.(url, init)
    if (custom) return custom
    return dataAnswer(url)
  }
}

/** Answers the data endpoints; the caller handles the login. */
function dataAnswer(url: string): Response {
  const window = dateWindow(Date.now())
  if (url === `${ORIGIN}/api/account`) {
    return jsonResponse({
      budget_rmb: 1050,
      spend_rmb: 105.35,
      reset_at: '2027-01-01T00:00:00Z'
    })
  }
  if (url.includes('/api/analytics/console/usage')) {
    return jsonResponse({
      bucket: 'day',
      start_at: `${window.monthStart}T00:00:00+08:00`,
      end_at: new Date().toISOString(),
      rows: [
        {
          date: window.today,
          model: 'deepseek-flash',
          client: 'OMP',
          calls: 1,
          tokens: 214_000_000,
          cost: 14.4,
          failed: 0
        },
        {
          date: window.today,
          model: 'deepseek-flash',
          client: 'Pi',
          calls: 2,
          tokens: 100_000_000,
          cost: 5.6,
          failed: 0
        }
      ]
    })
  }
  if (url.includes('/api/leaderboard')) {
    // The week and the month both pass `start_date`; match the exact date, not the parameter.
    if (url.includes(`start_date=${window.weekStart}`)) {
      return jsonResponse({
        leaderboard: [
          { username: 'fengkewei', total_tokens: 750, total_spend: 260 },
          { username: 'other', total_tokens: 900, total_spend: 200 }
        ]
      })
    }
    if (url.includes(`start_date=${window.monthStart}`)) {
      return jsonResponse({
        leaderboard: [
          { username: 'fengkewei', total_tokens: 500, total_spend: 72 },
          { username: 'other', total_tokens: 900, total_spend: 200 }
        ]
      })
    }
    return jsonResponse({
      leaderboard: [
        { username: 'someone', total_tokens: 20, total_spend: 300 },
        { username: 'fengkewei', total_tokens: 1000, total_spend: 108 }
      ]
    })
  }
  return jsonResponse({ error: 'unexpected url' }, 404)
}

test('usage.get answers the whole snapshot after one SSO login, keyed by the api_key', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({ nextKey: () => 'sk-test' })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'ok')
    const snapshot: UsageSnapshot = result.snapshot
    assert.equal(snapshot.account.spend, 105.35)
    assert.equal(snapshot.account.budget, 1050)
    assert.equal(snapshot.account.usedPercent, 10)
    // Today and month totals come from the usage rows: calls 1 + 2, tokens 314M, cost 20.
    assert.equal(snapshot.month.requests, 3)
    assert.equal(snapshot.month.tokens, 314_000_000)
    assert.ok(Math.abs(snapshot.month.spend - 20) < 1e-9)
    assert.equal(snapshot.today.tokens, 314_000_000)
    assert.ok(Math.abs(snapshot.today.spend - 20) < 1e-9)
    assert.equal(snapshot.models.month[0].name, 'deepseek-flash')
    // Both rows already carry the caller and a date, so one request feeds every window.
    assert.equal(snapshot.clients.month.length, 2)
    assert.equal(snapshot.clients.month[0].name, 'OMP')
    assert.equal(snapshot.clients.month[0].spend, 14.4)
    assert.equal(snapshot.clients.month[0].tokens, 214_000_000)
    assert.equal(snapshot.clients.month[1].name, 'Pi')
    assert.equal(snapshot.clients.today.length, 2)
    assert.equal(snapshot.rank.today.total, 2)
    assert.equal(snapshot.rank.today.tokenRank, 1)
    assert.equal(snapshot.rank.today.spendRank, 2)
    assert.equal(snapshot.rank.month.tokenRank, 2)
    assert.equal(snapshot.rank.month.spendRank, 2)
    // The week ranks from its own answer: 2nd by tokens, 1st by spend.
    assert.equal(snapshot.rank.week.total, 2)
    assert.equal(snapshot.rank.week.tokenRank, 2)
    assert.equal(snapshot.rank.week.spendRank, 1)

    // SSO flow, then account + usage + three leaderboard windows; no removed /logs/stats call.
    const dataCalls = fake.calls.filter(
      (call) =>
        call.url.startsWith(`${ORIGIN}/api/`) && !call.url.startsWith(`${ORIGIN}/api/auth/`)
    )
    assert.equal(dataCalls.length, 5)
    assert.ok(fake.calls.every((call) => !call.url.includes('/api/logs/stats')))
    assert.ok(fake.calls.every((call) => call.url !== `${ORIGIN}/api/auth/login`))
    // The password only travels in the executor POST body, never in a URL.
    const posts = fake.calls.filter((call) => call.init?.method === 'POST')
    assert.equal(posts.length, 1)
    assert.ok(posts[0].url.startsWith(EXECUTOR_URL))
    const postBody: unknown = JSON.parse(String(posts[0].init?.body))
    assert.ok(postBody !== null && typeof postBody === 'object' && 'password' in postBody)
    assert.equal(postBody.password, PASSWORD)
    assert.ok(fake.calls.every((call) => !call.url.includes(PASSWORD)))
    assert.ok(fake.calls.every((call) => !call.url.includes('fengkewei')))
    // Cookies stay per host and the login session replaces the SSO state cookie.
    assert.match(headerOf(fake.calls.find((call) => call.url.startsWith(CALLBACK_URL)), 'Cookie') ?? '', /session=sso-state/)
    assert.match(headerOf(fake.calls.find((call) => call.url === `${ORIGIN}/api/auth/me`), 'Cookie') ?? '', /session=logged-in/)
    const window = dateWindow(Date.now())
    const usageCall = fake.calls.find((call) =>
      call.url.includes('/api/analytics/console/usage')
    )
    assert.ok(usageCall)
    assert.ok(usageCall.url.includes('start_at='))
    assert.ok(usageCall.url.includes('end_at='))
    const reportStartIso = new Date(
      `${reportStart(window)}T00:00:00+08:00`
    ).toISOString()
    assert.ok(usageCall.url.includes(`start_at=${encodeURIComponent(reportStartIso)}`))
    assert.equal(
      headerOf(
        fake.calls.find((call) => call.url.endsWith('/api/account')),
        'Authorization'
      ),
      'Bearer sk-test'
    )
    assert.ok(
      fake.calls.some(
        (call) =>
          call.url.includes('/api/leaderboard') &&
          call.url.includes(`start_date=${window.weekStart}`)
      )
    )
    assert.ok(
      fake.calls.some(
        (call) =>
          call.url.includes('/api/leaderboard') &&
          call.url.includes(`start_date=${window.monthStart}`)
      )
    )

    // The snapshot is cached (storage:own) and never holds the password.
    const cached = JSON.stringify(host.data().storage)
    assert.match(cached, /"version":7/)
    assert.equal(cached.includes(PASSWORD), false)
    assert.deepEqual(worker.logs, [])
    // The api_key from /auth/me is persisted so later reads skip SSO.
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-test'
    })
    const callsBeforeSecond = fake.calls.length
    const ssoBeforeSecond = fake.calls.filter((call) => call.url === SSO_URL).length
    const second = await worker.request('usage.get')
    assert.ok(second.kind === 'ok')
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, ssoBeforeSecond)
    const secondCalls = fake.calls.slice(callsBeforeSecond)
    assert.equal(secondCalls.length, 5)
    assert.ok(
      secondCalls.every((call) => headerOf(call, 'Authorization') === 'Bearer sk-test')
    )
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('usage.get uses a stored API key directly without logging in', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', apiKey: 'sk-stored' } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite()
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'ok')
    assert.equal(result.snapshot.account.spend, 105.35)
    assert.equal(fake.calls.length, 5)
    assert.ok(fake.calls.every((call) => call.url.startsWith(`${ORIGIN}/api/`)))
    assert.ok(fake.calls.every((call) => headerOf(call, 'Authorization') === 'Bearer sk-stored'))
    assert.ok(fake.calls.every((call) => !call.url.includes('/api/auth/')))
    assert.deepEqual(host.data().secrets, { username: 'fengkewei', apiKey: 'sk-stored' })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('week-spanning report start keeps prior-month rows out of month totals', async () => {
  const fixedNow = Date.parse('2027-01-01T04:00:00Z') // Friday; week starts 2026-12-28.
  const realNow = Date.now
  Date.now = () => fixedNow
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    nextKey: () => 'sk-test',
    data: (url) =>
      url.includes('/api/analytics/console/usage')
        ? jsonResponse({
            bucket: 'day',
            rows: [
              { date: '2026-12-28', model: 'old-model', client: 'OMP', calls: 10, tokens: 9900, cost: 99, failed: 0 },
              { date: '2026-12-31', model: 'yesterday-model', client: 'OMP', calls: 3, tokens: 700, cost: 7, failed: 0 },
              { date: '2027-01-01', model: 'qwen-max', client: 'Pi', calls: 4, tokens: 200, cost: 2, failed: 0 },
              { date: '2027-01-01', model: 'tiny-model', client: 'OMP', calls: 1, tokens: 10, cost: 0.002, failed: 0 },
              { date: '2027-01-01', client: 'OMP', calls: 1, tokens: 100, cost: 1, failed: 0 }
            ]
          })
        : null
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'ok')
    const snapshot = result.snapshot
    assert.equal(snapshot.month.startDate, '2027-01-01')
    assert.equal(snapshot.month.endDate, '2027-01-01')
    // Tiny-spend and missing-model rows still count toward today and month totals.
    assert.ok(Math.abs(snapshot.today.spend - 3.002) < 1e-9)
    assert.equal(snapshot.today.tokens, 310)
    assert.ok(Math.abs(snapshot.month.spend - 3.002) < 1e-9)
    assert.equal(snapshot.month.tokens, 310)
    assert.equal(snapshot.month.requests, 6)
    // Prior-month rows feed the week breakdown but not the month totals or month breakdown.
    assert.deepEqual(
      snapshot.models.month.map((model) => model.name),
      ['qwen-max']
    )
    assert.deepEqual(
      snapshot.models.week.map((model) => model.name),
      ['old-model', 'yesterday-model', 'qwen-max']
    )

    const usageCall = fake.calls.find((call) =>
      call.url.includes('/api/analytics/console/usage')
    )
    assert.ok(usageCall)
    const weekStartIso = new Date('2026-12-28T00:00:00+08:00').toISOString()
    assert.ok(usageCall.url.includes(`start_at=${encodeURIComponent(weekStartIso)}`))
    assert.ok(fake.calls.every((call) => !call.url.includes('/api/logs/stats')))
  } finally {
    Date.now = realNow
    fake.restore()
    await worker.deactivate()
  }
})

test('without stored credentials the worker asks for them and calls nothing', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const fake = stubFetch(() => jsonResponse({ error: 'should not be called' }, 500))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.equal(fake.calls.length, 0)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('a rejected stored password returns needs_credentials', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: 'wrong' } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite()
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.equal(result.message, '账号或密码错误')
    assert.equal(fake.calls.filter((call) => call.url.startsWith(EXECUTOR_URL)).length, 2)
    assert.ok(fake.calls.every((call) => !call.url.startsWith(`${ORIGIN}/api/account`)))
    assert.deepEqual(host.data().secrets, { username: 'fengkewei', password: 'wrong' })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('an MFA account returns needs_credentials without touching data endpoints', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({ mfa: true })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.match(result.message ?? '', /二次验证/)
    assert.equal(fake.calls.filter((call) => call.init?.method === 'POST').length, 1)
    assert.ok(fake.calls.every((call) => !call.url.startsWith(`${ORIGIN}/api/account`)))
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('login refuses to follow a redirect to another host', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const fake = stubFetch((url) => {
    if (url === SSO_URL) return redirect('https://evil.example/login')
    return jsonResponse({ error: 'should not be called' }, 500)
  })
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'error')
    assert.match(result.message, /登录/)
    assert.equal(fake.calls.length, 1)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('a 401 from data endpoints falls back to SSO once and persists the fresh key', async () => {
  const host = mockHost({
    secrets: { username: 'fengkewei', password: PASSWORD, apiKey: 'sk-old' }
  })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    nextKey: () => 'sk-fresh',
    data: (url, init) => {
      if (!url.startsWith(`${ORIGIN}/api/`) || url.startsWith(`${ORIGIN}/api/auth/`)) return null
      return headerOf({ url, init }, 'Authorization') === 'Bearer sk-old'
        ? jsonResponse({ error: 'expired' }, 401)
        : null
    }
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'ok')
    assert.equal(result.snapshot.account.spend, 105.35)
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 1)
    const dataCalls = fake.calls.filter(
      (call) =>
        call.url.startsWith(`${ORIGIN}/api/`) && !call.url.startsWith(`${ORIGIN}/api/auth/`)
    )
    // Five failed attempts with the stale key, then five retries with the fresh one.
    assert.equal(
      dataCalls.filter((call) => headerOf(call, 'Authorization') === 'Bearer sk-old').length,
      5
    )
    assert.equal(
      dataCalls.filter((call) => headerOf(call, 'Authorization') === 'Bearer sk-fresh').length,
      5
    )
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-fresh'
    })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('an invalid API key without a stored password asks for credentials', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', apiKey: 'sk-dead' } })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    data: (url, init) => {
      if (!url.startsWith(`${ORIGIN}/api/`) || url.startsWith(`${ORIGIN}/api/auth/`)) return null
      return headerOf({ url, init }, 'Authorization') === 'Bearer sk-dead'
        ? jsonResponse({ error: 'invalid key' }, 401)
        : null
    }
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.match(result.message ?? '', /api key/i)
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 0)
    assert.deepEqual(host.data().secrets, { username: 'fengkewei' })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials stores accepted password credentials and the captured API key', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({ nextKey: () => 'sk-saved' })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const rejected = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: 'wrong'
    })
    assert.ok(rejected.kind === 'needs_credentials')
    assert.equal(rejected.message, '账号或密码错误')
    assert.deepEqual(host.data().secrets, {})

    const saved = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: PASSWORD
    })
    assert.ok(saved.kind === 'ok')
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-saved'
    })

    const callsBeforeBlank = fake.calls.length
    const blank = await worker.request('usage.saveCredentials', {
      username: ' ',
      password: ''
    })
    assert.ok(blank.kind === 'needs_credentials')
    assert.equal(blank.message, '请输入用户名')
    assert.equal(fake.calls.length, callsBeforeBlank)

    const neither = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: '',
      apiKey: ''
    })
    assert.ok(neither.kind === 'needs_credentials')
    assert.match(neither.message ?? '', /密码或 API Key/)
    assert.equal(fake.calls.length, callsBeforeBlank)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials with a valid API key stores it and skips SSO', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const site = createFakeSite()
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const saved = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-input'
    })
    assert.ok(saved.kind === 'ok')
    assert.equal(saved.snapshot.account.spend, 105.35)
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 0)
    assert.equal(
      fake.calls.filter((call) => call.url === `${ORIGIN}/api/auth/me`).length,
      0
    )
    assert.ok(
      fake.calls
        .filter((call) => call.url === `${ORIGIN}/api/account`)
        .every((call) => headerOf(call, 'Authorization') === 'Bearer sk-input')
    )
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-input'
    })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials accepts an API key alone without storing a password', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const site = createFakeSite()
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const saved = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: '',
      apiKey: 'sk-only'
    })
    assert.ok(saved.kind === 'ok')
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 0)
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      apiKey: 'sk-only'
    })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials with an invalid API key falls back to the password', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    nextKey: () => 'sk-fresh',
    data: (url, init) => {
      if (url === `${ORIGIN}/api/account`) {
        return headerOf({ url, init }, 'Authorization') === 'Bearer sk-fresh'
          ? null
          : jsonResponse({ error: 'invalid key' }, 401)
      }
      return null
    }
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const saved = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-invalid'
    })
    assert.ok(saved.kind === 'ok')
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 1)
    const authHeaders = fake.calls
      .filter((call) => call.url === `${ORIGIN}/api/account`)
      .map((call) => headerOf(call, 'Authorization'))
    assert.ok(authHeaders.includes('Bearer sk-invalid'))
    assert.ok(authHeaders.includes('Bearer sk-fresh'))
    assert.deepEqual(host.data().secrets, {
      username: 'fengkewei',
      password: PASSWORD,
      apiKey: 'sk-fresh'
    })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials with an invalid API key and no password asks for a password', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    data: (url, init) => {
      if (url === `${ORIGIN}/api/account` && headerOf({ url, init }, 'Authorization') === 'Bearer sk-invalid') {
        return jsonResponse({ error: 'invalid key' }, 401)
      }
      return null
    }
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.saveCredentials', {
      username: 'fengkewei',
      password: '',
      apiKey: 'sk-invalid'
    })
    assert.ok(result.kind === 'needs_credentials')
    assert.match(result.message ?? '', /密码/)
    assert.equal(fake.calls.filter((call) => call.url === SSO_URL).length, 0)
    assert.deepEqual(host.data().secrets, {})
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('clearCredentials forgets the account and stops calling the site', async () => {
  const host = mockHost({
    secrets: { username: 'fengkewei', password: PASSWORD, apiKey: 'sk-test' }
  })
  const worker = await mountWorker(main, { host })
  const fake = stubFetch(() => jsonResponse({ error: 'should not be called' }, 500))
  try {
    const cleared = await worker.request('usage.clearCredentials')
    assert.ok(cleared.kind === 'needs_credentials')
    assert.deepEqual(host.data().secrets, {})
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.equal(fake.calls.length, 0)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('a failed refresh answers the cached snapshot as stale', async () => {
  const snapshot = sampleSnapshot()
  const host = mockHost({
    secrets: { username: 'fengkewei', password: PASSWORD },
    storage: { lastSnapshot: { version: 7, snapshot } }
  })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    nextKey: () => 'sk-test',
    data: () => jsonResponse({ error: '服务暂不可用' }, 503)
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'error')
    assert.equal(result.status, 503)
    assert.equal(result.message, '服务暂不可用')
    assert.deepEqual(result.stale, snapshot)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('ignores a cache written before the yuan switch', async () => {
  const oldSnapshot = { ...sampleSnapshot(), exchangeRate: 7 }
  const host = mockHost({
    secrets: { username: 'fengkewei', password: PASSWORD },
    storage: { lastSnapshot: { version: 2, snapshot: oldSnapshot } }
  })
  const worker = await mountWorker(main, { host })
  const site = createFakeSite({
    nextKey: () => 'sk-test',
    data: () => jsonResponse({ error: '服务暂不可用' }, 503)
  })
  const fake = stubFetch((url, init) => site(url, init))
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'error')
    assert.equal(result.stale, undefined)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})
