// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { UsageResult } from './model'
import { sampleSnapshot } from './sample'

test('renders the worker snapshot in one pass', async () => {
  const snapshot = sampleSnapshot()
  let calls = 0
  const host = mockHost({
    requests: {
      'usage.get': () => {
        calls += 1
        return { kind: 'ok', snapshot }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: '¥105.35' }))
    assert.ok(view.find({ text: '已用 10.0%' }))
    assert.ok(view.find({ text: '月度额度 ¥1050.00 · 额度重置 2027-01-01' }))
    assert.ok(view.find({ text: /214M/ }))
    assert.ok(view.find({ text: /8,357/ }))
    assert.ok(view.find({ text: /1\.24G/ }))
    assert.ok(view.find({ text: '2 / 56' }))
    assert.ok(view.find({ text: '9 / 56' }))
    // Each block opens on today; the week and month answers stay behind their tabs.
    assert.equal(view.find({ text: '3 / 78' }), null)
    assert.equal(view.find({ text: '4 / 100' }), null)
    // Ranks carry only the rank; the amounts live in the stats row.
    assert.equal(view.find({ text: '206.9M' }), null)
    assert.equal(view.find({ text: '1.29G' }), null)
    const stats = view.find({ type: 'KeyValue' })
    assert.ok(stats)
    const items = stats.props.items as { label: string; value: string }[]
    assert.ok(items.some((item) => item.label === '今日支出' && item.value === '¥20.86'))
    // Both breakdowns open on today: that window's models and that window's callers.
    assert.ok(view.find({ text: 'deepseek/deepseek-flash' }))
    assert.ok(view.find({ text: '¥12.40 · 62.0%' }))
    assert.ok(view.find({ text: '按调用端' }))
    assert.ok(view.find({ text: 'OMP' }))
    assert.ok(view.find({ text: '¥8.40 · 47.5%' }))
    assert.ok(view.find({ text: '120M · 45.2%' }))
    assert.ok(view.find({ text: 'DeepSeek Harness' }))
    assert.ok(view.find({ text: '更换账号' }))
    assert.equal(calls, 1)

    await view.press({ text: '刷新' })
    assert.equal(calls, 2)

    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('an absent account shows the board length beside a dash', async () => {
  const ready = sampleSnapshot()
  const host = mockHost({
    requests: {
      'usage.get': () => ({
        kind: 'ok',
        snapshot: sampleSnapshot({
          rank: {
            today: { total: 107, tokens: null, spend: null, tokenRank: null, spendRank: null },
            week: ready.rank.week,
            month: ready.rank.month
          }
        })
      })
    }
  })
  const view = await mount(panel, { host })
  try {
    // The length is reported instead of a guessed cap, so the reader knows how many rows were ranked.
    assert.ok(view.find({ text: '— / 107' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('asks for credentials and never renders the password or API key', async () => {
  const snapshot = sampleSnapshot()
  let saved: { username: string; password: string; apiKey?: string } | null = null
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials' }),
      'usage.saveCredentials': (input) => {
        saved = input
        return { kind: 'ok', snapshot }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: '连接 HYQ AI' }))
    assert.equal(view.find({ text: '¥105.35' }), null)

    await view.type({ label: '用户名' }, 'fengkewei')
    await view.type({ label: '密码' }, 's3cret-pw')
    await view.type({ label: 'API Key（可选）' }, 'sk-ui-secret')
    assert.equal(view.findAll({ text: /s3cret-pw/ }).length, 0)
    assert.equal(view.findAll({ text: /sk-ui-secret/ }).length, 0)

    await view.press({ text: '保存并读取' })
    assert.deepEqual(saved, {
      username: 'fengkewei',
      password: 's3cret-pw',
      apiKey: 'sk-ui-secret'
    })
    assert.ok(view.find({ text: '¥105.35' }))
    assert.equal(view.findAll({ text: /s3cret-pw/ }).length, 0)
    assert.equal(view.findAll({ text: /sk-ui-secret/ }).length, 0)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('an API key alone can be saved without a password', async () => {
  const snapshot = sampleSnapshot()
  let saved: { username: string; password: string; apiKey?: string } | null = null
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials' }),
      'usage.saveCredentials': (input) => {
        saved = input
        return { kind: 'ok', snapshot }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    await view.type({ label: '用户名' }, 'fengkewei')
    await view.type({ label: 'API Key（可选）' }, 'sk-only-key')
    await view.press({ text: '保存并读取' })
    assert.deepEqual(saved, { username: 'fengkewei', password: '', apiKey: 'sk-only-key' })
    assert.ok(view.find({ text: '¥105.35' }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('the form requires a username and either a password or an API key', async () => {
  let saved = 0
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials' }),
      'usage.saveCredentials': () => {
        saved += 1
        return { kind: 'needs_credentials' }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    await view.press({ text: '保存并读取' })
    assert.equal(saved, 0)
    assert.ok(view.find({ text: '请输入用户名' }))
    await view.type({ label: '用户名' }, 'fengkewei')
    await view.press({ text: '保存并读取' })
    assert.equal(saved, 0)
    assert.ok(view.find({ text: '请输入密码或 API Key' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('a rejected login is a Callout, not a blank panel', async () => {
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials', message: '账号或密码错误' })
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.findAll({ text: /登录失败/ }).length > 0)
    assert.ok(view.find({ text: '账号或密码错误' }))
    assert.ok(view.find({ text: '连接 HYQ AI' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('更换账号 clears the saved credentials and shows the form again', async () => {
  const snapshot = sampleSnapshot()
  let cleared = 0
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'ok', snapshot }),
      'usage.clearCredentials': () => {
        cleared += 1
        return { kind: 'needs_credentials' }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: '¥105.35' }))
    await view.press({ text: '更换账号' })
    assert.equal(cleared, 1)
    assert.ok(view.find({ text: '连接 HYQ AI' }))
    assert.equal(view.find({ text: '¥105.35' }), null)
  } finally {
    await view.unmount()
  }
})

test('shows the failure with its status and keeps the cached snapshot', async () => {
  const snapshot = sampleSnapshot()
  const host = mockHost({
    requests: {
      'usage.get': () =>
        ({ kind: 'error', status: 503, message: '服务暂不可用', stale: snapshot }) satisfies UsageResult
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: 'HTTP 503 · 服务暂不可用' }))
    assert.ok(view.find({ text: '¥105.35' }))
    assert.ok(view.find({ text: /缓存/ }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('打开网站 opens the HYQ dashboard in the browser', async () => {
  const snapshot = sampleSnapshot()
  const host = mockHost({
    requests: {
      'usage.get': () => ({ kind: 'ok', snapshot })
    }
  })
  const view = await mount(panel, { host })
  try {
    await view.press({ text: '打开网站' })
    assert.deepEqual(host.callsOf('shell.openExternal'), [
      { url: 'https://ohmyai.hyqubit.com/dashboard' }
    ])
    assert.deepEqual(view.refusals, [])
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

/** Waits for the panel to reach a condition; retries run on real timers. */
async function until(condition: () => boolean, timeoutMs = 6_000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for the panel')
    await delay(50)
  }
}

test('a transient failure retries on its own and recovers', async () => {
  const snapshot = sampleSnapshot()
  let calls = 0
  const host = mockHost({
    requests: {
      'usage.get': () => {
        calls += 1
        return calls === 1
          ? ({ kind: 'error', status: null, message: '无法连接 ohmyai.hyqubit.com' } satisfies UsageResult)
          : ({ kind: 'ok', snapshot } satisfies UsageResult)
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.equal(calls, 1)
    assert.ok(view.find({ text: '无法连接 ohmyai.hyqubit.com' }))
    await until(() => calls >= 2)
    await view.settled()
    assert.equal(calls, 2)
    assert.ok(view.find({ text: '¥105.35' }))
    assert.equal(view.find({ text: '读取失败' }), null)
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('a rejected request is not retried', async () => {
  let calls = 0
  const host = mockHost({
    requests: {
      'usage.get': () => {
        calls += 1
        return ({ kind: 'error', status: 403, message: '无权限' } satisfies UsageResult)
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    await delay(2_500)
    assert.equal(calls, 1)
    assert.ok(view.find({ text: 'HTTP 403 · 无权限' }))
    assert.equal(view.find({ text: /自动重试/ }), null)
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})
