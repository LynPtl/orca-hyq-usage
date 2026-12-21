import { assert, test } from 'orca/testing'
import {
  budgetLine,
  buildSnapshot,
  clampPercent,
  dateWindow,
  formatCompactTokens,
  formatCount,
  formatMoney,
  formatPercent,
  resetDateAt,
  reportStart,
  siteDate,
  weekStartOf,
  type BuildSnapshotInput
} from './model'

const CNY = 108.3525

function input(overrides: Partial<BuildSnapshotInput> = {}): BuildSnapshotInput {
  return {
    now: Date.parse('2026-12-09T04:00:00Z'),
    account: { budget_rmb: 1050, spend_rmb: 105.35, reset_at: '2027-01-01T00:00:00Z' },
    monthUsage: {
      rows: [
        { model: 'deepseek-flash', client: 'OMP', calls: 100, cost: 46.2015, tokens: 400_000_000, date: '2026-12-09' },
        { model: 'deepseek-flash', client: 'OMP', calls: 20, cost: 10, tokens: 100_000_000, date: '2026-12-09' },
        { model: 'qwen-max', client: 'Pi', calls: 5, cost: 4.4, tokens: 50_000_000, date: '2026-12-09' }
      ]
    },
    leaderboard: {
      leaderboard: [
        { username: 'someone', total_tokens: 20, total_spend: 300 },
        { username: 'fengkewei', total_tokens: 1000, total_spend: 108 }
      ]
    },
    weekLeaderboard: {
      leaderboard: [
        { username: 'fengkewei', total_tokens: 700, total_spend: 50 },
        { username: 'other', total_tokens: 900, total_spend: 200 }
      ]
    },
    monthLeaderboard: {
      leaderboard: [
        { username: 'fengkewei', total_tokens: 500, total_spend: 72 },
        { username: 'other', total_tokens: 900, total_spend: 200 }
      ]
    },
    username: 'fengkewei',
    ...overrides
  }
}

test('keeps the account card and every usage amount in yuan', () => {
  const snapshot = buildSnapshot(input())
  assert.equal(snapshot.account.spend, 105.35)
  assert.equal(snapshot.account.budget, 1050)
  assert.equal(snapshot.account.usedPercent, 10)
  assert.equal(snapshot.account.resetDate, '2027-01-01')
  // Today and month totals are summed from the raw usage rows, not a separate stats call.
  assert.ok(Math.abs(snapshot.month.spend - 60.6015) < 1e-9)
  assert.equal(snapshot.month.requests, 125)
  assert.equal(snapshot.month.tokens, 550_000_000)
  assert.equal(snapshot.month.startDate, '2026-12-01')
  assert.equal(snapshot.month.endDate, '2026-12-09')
  assert.ok(Math.abs(snapshot.today.spend - 60.6015) < 1e-9)
  assert.equal(snapshot.today.tokens, 550_000_000)
  // Model spend is the month's cost rows as the site reports them, in yuan. The share is
  // against the rows that carry a model, so the models of a window add up to 100%.
  const monthModels = snapshot.models.month
  assert.equal(monthModels[0].name, 'deepseek-flash')
  const flashCny = 46.2015 + 10
  assert.ok(Math.abs(monthModels[0].spend - flashCny) < 1e-9)
  assert.ok(Math.abs(monthModels[0].share - (flashCny / (flashCny + 4.4)) * 100) < 0.06)
  // The same rows are grouped by caller, each share against its own window total.
  const monthClients = snapshot.clients.month
  assert.equal(monthClients[0].name, 'OMP')
  assert.ok(Math.abs(monthClients[0].spend - 56.2015) < 1e-9)
  assert.equal(monthClients[0].tokens, 500_000_000)
  assert.equal(monthClients[0].spendShare, 92.7)
  assert.equal(monthClients[0].tokenShare, 90.9)
  assert.equal(monthClients[1].name, 'Pi')
  assert.equal(monthClients[1].tokens, 50_000_000)
  assert.equal(monthClients[1].spendShare, 7.3)
  // Every sample row is dated today, so all three windows agree.
  assert.deepEqual(
    snapshot.clients.today.map((client) => client.name),
    ['OMP', 'Pi']
  )
  assert.equal(snapshot.clients.week[0].spendShare, 92.7)
  assert.equal(snapshot.rank.today.total, 2)
  assert.equal(snapshot.rank.today.tokenRank, 1)
  assert.equal(snapshot.rank.today.spendRank, 2)
  assert.equal(snapshot.rank.today.tokens, 1000)
  assert.equal(snapshot.rank.today.spend, 108)
  assert.equal(snapshot.rank.month.tokenRank, 2)
  assert.equal(snapshot.rank.month.spendRank, 2)
  assert.equal(snapshot.rank.month.tokens, 500)
  assert.equal(snapshot.rank.month.spend, 72)
  // Budget percent uses the account card alone: 105.35 / 1050 = 10.0%.
  assert.equal(snapshot.account.usedPercent, 10)
})

test('budget null, budget zero and spend above budget', () => {
  const noBudget = buildSnapshot(input({ account: { spend_rmb: 105.35, budget_rmb: null } }))
  assert.equal(noBudget.account.budget, null)
  assert.equal(noBudget.account.usedPercent, null)
  assert.equal(budgetLine(noBudget.account), '月度额度未设置')
  assert.equal(formatPercent(noBudget.account.usedPercent), null)

  const zero = buildSnapshot(
    input({ account: { spend_rmb: 5, budget_rmb: 0, reset_at: '2027-01-01' } })
  )
  assert.equal(zero.account.usedPercent, null)
  assert.equal(budgetLine(zero.account), '月度额度 ¥0.00 · 额度重置 2027-01-01')

  const over = buildSnapshot(
    input({ account: { spend_rmb: 1234.8, budget_rmb: 1050, reset_at: '2027-01-01T00:00:00Z' } })
  )
  assert.equal(over.account.usedPercent, 117.6)
  assert.equal(clampPercent(over.account.usedPercent), 100)
  assert.equal(formatPercent(over.account.usedPercent), '117.6%')
  assert.equal(formatPercent(10), '10.0%')
  assert.equal(budgetLine(over.account), '月度额度 ¥1050.00 · 额度重置 2027-01-01')
})

test('the month window follows the site timezone across a year boundary', () => {
  const before = dateWindow(Date.parse('2026-12-31T15:59:00Z'))
  assert.equal(before.today, '2026-12-31')
  assert.equal(before.monthStart, '2026-12-01')

  const after = dateWindow(Date.parse('2026-12-31T16:00:00Z'))
  assert.equal(after.today, '2027-01-01')
  assert.equal(after.monthStart, '2027-01-01')

  // 2026-12-31 is a Thursday, 2027-01-01 a Friday: both sit in the week of Monday 2026-12-28.
  assert.equal(before.weekStart, '2026-12-28')
  assert.equal(after.weekStart, '2026-12-28')

  assert.equal(siteDate(Date.parse('2025-12-31T16:00:00Z')), '2026-01-01')
})

test('the week window runs Monday to Sunday', () => {
  assert.equal(weekStartOf('2026-12-14'), '2026-12-14') // Monday
  assert.equal(weekStartOf('2026-12-16'), '2026-12-14') // Wednesday
  assert.equal(weekStartOf('2026-12-20'), '2026-12-14') // Sunday stays in the same week
  assert.equal(weekStartOf('2026-12-21'), '2026-12-21') // next Monday
  // A week that spans the new year: Monday 2026-12-28 .. Sunday 2027-01-03.
  assert.equal(weekStartOf('2027-01-01'), '2026-12-28')
  assert.equal(weekStartOf('2027-01-03'), '2026-12-28')
  assert.equal(weekStartOf('2027-01-04'), '2027-01-04')
  // An unreadable date is passed through rather than guessed at.
  assert.equal(weekStartOf('not-a-date'), 'not-a-date')
})

test('the usage report starts at the week when the week began last month', () => {
  // Monday 2026-12-28 .. Sunday 2027-01-03, so 2027-01-01's week starts in the old month.
  const spanning = dateWindow(Date.parse('2027-01-01T04:00:00Z'))
  assert.equal(spanning.today, '2027-01-01')
  assert.equal(spanning.monthStart, '2027-01-01')
  assert.equal(spanning.weekStart, '2026-12-28')
  assert.equal(reportStart(spanning), '2026-12-28')
  // Inside a single month the month's first day is the earlier bound.
  assert.equal(reportStart(dateWindow(Date.parse('2026-12-16T04:00:00Z'))), '2026-12-01')
})

test('models cap at five plus an aggregated 其他 row', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((model, index) => ({
    model,
    cost: 7 * (index + 1),
    date: '2026-12-05'
  }))
  const snapshot = buildSnapshot(
    input({
      monthUsage: { rows },
      leaderboard: { leaderboard: [] }
    })
  )
  assert.deepEqual(
    snapshot.models.month.map((model) => model.name),
    ['g', 'f', 'e', 'd', 'c', '其他']
  )
  assert.equal(snapshot.models.month[5].spend, 21)
  const shareSum = snapshot.models.month.reduce((sum, model) => sum + model.share, 0)
  assert.ok(Math.abs(shareSum - 100) < 0.2)
})

test('callers are aggregated and capped at five plus 其他', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((client, index) => ({
    client,
    cost: 7 * (index + 1),
    tokens: 1000 * (index + 1),
    date: '2026-12-05'
  }))
  const snapshot = buildSnapshot(
    input({
      monthUsage: { rows },
      leaderboard: { leaderboard: [] },
      weekLeaderboard: { leaderboard: [] },
      monthLeaderboard: { leaderboard: [] }
    })
  )
  assert.deepEqual(
    snapshot.clients.month.map((client) => client.name),
    ['g', 'f', 'e', 'd', 'c', '其他']
  )
  // The tail keeps both totals, so its two shares stay comparable.
  assert.equal(snapshot.clients.month[5].spend, 21)
  assert.equal(snapshot.clients.month[5].tokens, 3000)
  // A caller whose money rounds to ¥0.00 is dropped, like the model list.
  const quiet = buildSnapshot(
    input({
      monthUsage: {
        rows: [
          { client: 'real', cost: 30, tokens: 1000, date: '2026-12-05' },
          { client: 'rounding-error', cost: 0.002, tokens: 5, date: '2026-12-05' }
        ]
      }
    })
  )
  assert.deepEqual(
    quiet.clients.month.map((client) => client.name),
    ['real']
  )
})

test('today and month totals include tiny-spend and unnamed rows excluded from breakdowns', () => {
  const snapshot = buildSnapshot(
    input({
      monthUsage: {
        rows: [
          { date: '2026-12-09', model: 'deepseek-flash', client: 'OMP', cost: 1.5, tokens: 1000, calls: 2 },
          { date: '2026-12-09', model: 'rounding', client: 'Pi', cost: 0.002, tokens: 10, calls: 1 },
          { date: '2026-12-09', client: 'OMP', cost: 2, tokens: 200, calls: 3 },
          { date: '2026-12-09', model: 'qwen-max', cost: 3, tokens: 300, calls: 4 },
          { date: '2026-12-09', cost: 4, tokens: 400, calls: 5 }
        ]
      }
    })
  )
  assert.ok(Math.abs(snapshot.today.spend - 10.502) < 1e-9)
  assert.equal(snapshot.today.tokens, 1910)
  assert.ok(Math.abs(snapshot.month.spend - 10.502) < 1e-9)
  assert.equal(snapshot.month.tokens, 1910)
  assert.equal(snapshot.month.requests, 15)
  // The tiny-spend and unnamed rows are still missing from the breakdown lists.
  assert.deepEqual(
    snapshot.models.today.map((model) => model.name),
    ['qwen-max', 'deepseek-flash']
  )
  assert.deepEqual(
    snapshot.clients.today.map((client) => client.name),
    ['OMP']
  )
})

test('yesterday counts toward the month but not today', () => {
  const snapshot = buildSnapshot(
    input({
      monthUsage: {
        rows: [
          { date: '2026-12-08', model: 'qwen-max', client: 'OMP', cost: 7, tokens: 700, calls: 7 },
          { date: '2026-12-09', model: 'deepseek-flash', client: 'Pi', cost: 2, tokens: 200, calls: 2 }
        ]
      }
    })
  )
  assert.equal(snapshot.today.spend, 2)
  assert.equal(snapshot.today.tokens, 200)
  assert.equal(snapshot.month.spend, 9)
  assert.equal(snapshot.month.tokens, 900)
  assert.equal(snapshot.month.requests, 9)
  assert.deepEqual(
    snapshot.models.today.map((model) => model.name),
    ['deepseek-flash']
  )
  assert.deepEqual(
    snapshot.models.month.map((model) => model.name),
    ['qwen-max', 'deepseek-flash']
  )
})

test('month totals exclude prior-month rows returned for a week spanning two months', () => {
  const snapshot = buildSnapshot(
    input({
      now: Date.parse('2027-01-01T04:00:00Z'),
      monthUsage: {
        rows: [
          { date: '2026-12-28', model: 'old-model', client: 'OMP', cost: 99, tokens: 9900, calls: 10 },
          { date: '2026-12-31', model: 'yesterday-model', client: 'OMP', cost: 7, tokens: 700, calls: 3 },
          { date: '2027-01-01', model: 'deepseek-flash', client: 'Pi', cost: 2, tokens: 200, calls: 4 }
        ]
      }
    })
  )
  assert.equal(snapshot.month.startDate, '2027-01-01')
  assert.equal(snapshot.today.spend, 2)
  assert.equal(snapshot.month.spend, 2)
  assert.equal(snapshot.month.tokens, 200)
  assert.equal(snapshot.month.requests, 4)
  // The week window still includes the prior-month rows the report start asked for.
  assert.equal(
    snapshot.models.week.reduce((sum, model) => sum + model.spend, 0),
    108
  )
  assert.deepEqual(
    snapshot.models.month.map((model) => model.name),
    ['deepseek-flash']
  )
})

test('callers are split by day and by the site week', () => {
  const snapshot = buildSnapshot(
    input({
      // Wednesday 2026-12-16 12:00 in Shanghai; the week starts Monday 2026-12-14.
      now: Date.parse('2026-12-16T04:00:00Z'),
      monthUsage: {
        rows: [
          { date: '2026-12-14', client: 'OMP', cost: 10, tokens: 1000 },
          { date: '2026-12-16', client: 'Pi', cost: 30, tokens: 3000 },
          { date: '2026-12-10', client: 'OMP', cost: 60, tokens: 6000 }
        ]
      }
    })
  )
  assert.deepEqual(
    snapshot.clients.today.map((client) => client.name),
    ['Pi']
  )
  assert.deepEqual(
    snapshot.clients.week.map((client) => client.name),
    ['Pi', 'OMP']
  )
  assert.deepEqual(
    snapshot.clients.month.map((client) => client.name),
    ['OMP', 'Pi']
  )
  // Every window divides by its own total: 30/30, 30/40 and 70/100.
  assert.equal(snapshot.clients.today[0].spendShare, 100)
  assert.equal(snapshot.clients.week[0].spendShare, 75)
  assert.equal(snapshot.clients.month[0].spendShare, 70)
})

test('ranks by tokens and by spend, and keeps no rank for an absent account', () => {
  const board = {
    leaderboard: [
      { username: 'a', total_tokens: 100, total_spend: 720 },
      { username: 'me', total_tokens: 300, total_spend: 360 },
      { username: 'b', total_tokens: 300, total_spend: 720 }
    ]
  }
  const snapshot = buildSnapshot(
    input({
      leaderboard: board,
      weekLeaderboard: board,
      monthLeaderboard: { leaderboard: [] },
      username: 'me'
    })
  )
  // Token ties keep the site's row order: me before b.
  assert.equal(snapshot.rank.today.tokenRank, 1)
  assert.equal(snapshot.rank.today.spendRank, 3)
  assert.equal(snapshot.rank.today.total, 3)
  // The week board ranks independently, from its own answer.
  assert.equal(snapshot.rank.week.tokenRank, 1)
  assert.equal(snapshot.rank.week.spendRank, 3)
  assert.equal(snapshot.rank.week.total, 3)

  const absent = buildSnapshot(
    input({
      leaderboard: { leaderboard: [{ username: 'a', total_tokens: 1, total_spend: 1 }] },
      monthLeaderboard: { leaderboard: [] },
      username: 'me'
    })
  )
  assert.equal(absent.rank.today.tokenRank, null)
  assert.equal(absent.rank.today.spend, null)
  // The answer's own length is kept, so the panel can show "— / 1" instead of a bare dash.
  assert.equal(absent.rank.today.total, 1)

  // The endpoint decides how many rows to return; the model reports that count as-is.
  const long = Array.from({ length: 107 }, (_, index) => ({
    username: `u${index}`,
    total_tokens: 1000 - index,
    total_spend: 72
  }))
  const list = buildSnapshot(
    input({
      leaderboard: { leaderboard: long },
      monthLeaderboard: { leaderboard: [] },
      username: 'me'
    })
  )
  assert.equal(list.rank.today.tokenRank, null)
  assert.equal(list.rank.today.total, 107)
})

test('compact numbers and money', () => {
  assert.equal(formatCompactTokens(1_238_345_598), '1.24G')
  assert.equal(formatCompactTokens(1_500_000_000), '1.5G')
  assert.equal(formatCompactTokens(12_345), '12.3K')
  assert.equal(formatCompactTokens(999), '999')
  assert.equal(formatCompactTokens(0), '0')
  assert.equal(formatCount(8357), '8,357')
  assert.equal(formatMoney(15.049), '¥15.05')
  assert.equal(formatMoney(CNY), '¥108.35')
})

test('reset_at renders as a site date', () => {
  assert.equal(resetDateAt('2027-01-01T00:00:00Z'), '2027-01-01')
  assert.equal(resetDateAt('2027-01-01'), '2027-01-01')
  assert.equal(resetDateAt(null), null)
  assert.equal(resetDateAt('not a date'), null)
})
