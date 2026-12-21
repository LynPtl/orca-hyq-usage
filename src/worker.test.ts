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

test('usage.get answers the whole snapshot after one login, keyed by the api_key', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const fake = stubFetch((url, init) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      const body = JSON.parse(String(init?.body)) as { username: string; password: string }
      if (body.password !== PASSWORD) return jsonResponse({ error: 'bad' }, 401)
      return jsonResponse({ api_key: 'sk-test', authenticated: true, username: 'fengkewei' })
    }
    return dataAnswer(url)
  })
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

    // Login + account + usage + three leaderboard windows; no removed /logs/stats call.
    assert.equal(fake.calls.length, 6)
    assert.ok(fake.calls.every((call) => !call.url.includes('/api/logs/stats')))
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
  const fake = stubFetch((url, init) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      return jsonResponse({ api_key: 'sk-test', authenticated: true, username: 'fengkewei' })
    }
    if (url.includes('/api/analytics/console/usage')) {
      return jsonResponse({
        bucket: 'day',
        rows: [
          { date: '2026-12-28', model: 'old-model', client: 'OMP', calls: 10, tokens: 9900, cost: 99, failed: 0 },
          { date: '2026-12-31', model: 'yesterday-model', client: 'OMP', calls: 3, tokens: 700, cost: 7, failed: 0 },
          { date: '2027-01-01', model: 'qwen-max', client: 'Pi', calls: 4, tokens: 200, cost: 2, failed: 0 },
          { date: '2027-01-01', model: 'tiny-model', client: 'OMP', calls: 1, tokens: 10, cost: 0.002, failed: 0 },
          { date: '2027-01-01', client: 'OMP', calls: 1, tokens: 100, cost: 1, failed: 0 }
        ]
      })
    }
    return dataAnswer(url)
  })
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

test('a rejected stored password returns needs_credentials with the site message', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: 'wrong' } })
  const worker = await mountWorker(main, { host })
  const fake = stubFetch((url) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      return jsonResponse({ error: '账号或密码错误', success: false }, 401)
    }
    return dataAnswer(url)
  })
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'needs_credentials')
    assert.equal(result.message, '账号或密码错误')
    assert.equal(fake.calls.length, 1)
    assert.deepEqual(host.data().secrets, { username: 'fengkewei', password: 'wrong' })
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('a 401 from a data endpoint logs in again once and retries', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
  const worker = await mountWorker(main, { host })
  const issued: string[] = []
  const accountKeys: (string | null)[] = []
  const fake = stubFetch((url, init) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      const key = `sk-${issued.length + 1}`
      issued.push(key)
      return jsonResponse({ api_key: key, authenticated: true })
    }
    const key = headerOf({ url, init }, 'Authorization')
    if (url.endsWith('/api/account')) {
      accountKeys.push(key)
      if (key === 'Bearer sk-1') return jsonResponse({ error: 'expired' }, 401)
      return dataAnswer(url)
    }
    return dataAnswer(url)
  })
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'ok')
    assert.deepEqual(accountKeys, ['Bearer sk-1', 'Bearer sk-2'])
    assert.equal(issued.length, 2)
    assert.equal(fake.calls.filter((call) => call.url === `${ORIGIN}/api/auth/login`).length, 2)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('saveCredentials stores only accepted credentials, then answers the snapshot', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const fake = stubFetch((url, init) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      const body = JSON.parse(String(init?.body)) as { username: string; password: string }
      if (body.password !== PASSWORD) return jsonResponse({ error: '账号或密码错误' }, 401)
      return jsonResponse({ api_key: 'sk-saved', authenticated: true })
    }
    return dataAnswer(url)
  })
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
    assert.deepEqual(host.data().secrets, { username: 'fengkewei', password: PASSWORD })

    const blank = await worker.request('usage.saveCredentials', {
      username: ' ',
      password: ''
    })
    assert.ok(blank.kind === 'needs_credentials')
    assert.equal(blank.message, '请输入用户名和密码')
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})

test('clearCredentials forgets the account and stops calling the site', async () => {
  const host = mockHost({ secrets: { username: 'fengkewei', password: PASSWORD } })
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
  const fake = stubFetch((url) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      return jsonResponse({ api_key: 'sk-test', authenticated: true })
    }
    return jsonResponse({ error: '服务暂不可用' }, 503)
  })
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
  const fake = stubFetch((url) => {
    if (url === `${ORIGIN}/api/auth/login`) {
      return jsonResponse({ api_key: 'sk-test', authenticated: true })
    }
    return jsonResponse({ error: '服务暂不可用' }, 503)
  })
  try {
    const result = await worker.request('usage.get')
    assert.ok(result.kind === 'error')
    assert.equal(result.stale, undefined)
  } finally {
    fake.restore()
    await worker.deactivate()
  }
})
