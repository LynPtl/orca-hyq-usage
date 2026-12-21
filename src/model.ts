// Pure conversion and formatting helpers shared by src/worker.ts and src/panel.tsx.
// No `orca` import: unit-tested in Node by src/model.test.ts.

/** The site's display timezone (assets/format-*.js of the HYQ web app pins Asia/Shanghai). */
export const SITE_TIME_ZONE = 'Asia/Shanghai'
/** Money values throughout this module are yuan. */
export type ModelShare = { name: string; spend: number; share: number }

/** One model window (today, this week or the month to date). */
export type ModelShares = { today: ModelShare[]; week: ModelShare[]; month: ModelShare[] }

/** One caller, from the `client` field of the usage rows (`DeepSeek Harness`, `OMP`, ...),
 *  with its share of both the money and the tokens spent in that window. */
export type ClientShare = {
  name: string
  spend: number
  tokens: number
  /** share of the window's spend, one decimal */
  spendShare: number
  /** share of the window's tokens, one decimal */
  tokenShare: number
}

/** One caller window (today, this week or the month to date), each capped at 5 plus `其他`. */
export type ClientShares = { today: ClientShare[]; week: ClientShare[]; month: ClientShare[] }

/** One leaderboard window (today, the week or the month), with the account's own two ranks. */
export type BoardSummary = {
  /** Rows the endpoint returned; the panel shows the count even when the account is absent. */
  total: number
  /** The account's own token count, when it is in the list. */
  tokens: number | null
  /** The account's own spend in yuan, when it is in the list. */
  spend: number | null
  tokenRank: number | null
  spendRank: number | null
}
export type RankSummary = { today: BoardSummary; week: BoardSummary; month: BoardSummary }

export type UsageSnapshot = {
  fetchedAt: number
  account: {
    /** Month-to-date spend in yuan. */
    spend: number
    /** Monthly limit in yuan. */
    budget: number | null
    /** spend / budget * 100, one decimal; null when there is no usable budget. */
    usedPercent: number | null
    /** `reset_at` as a site-timezone date, `YYYY-MM-DD`; null when absent or unreadable. */
    resetDate: string | null
  }
  /** Today's log stats; `spend` is yuan. */
  today: { tokens: number; spend: number }
  month: { startDate: string; endDate: string; requests: number; tokens: number; spend: number }
  /** The month's models, highest spend first, capped at 5 plus an `其他` row. */
  models: ModelShares
  /** The month's callers, highest spend first, capped at 5 plus an `其他` row. */
  clients: ClientShares
  rank: RankSummary
}

export type UsageResult =
  | { kind: 'ok'; snapshot: UsageSnapshot }
  | { kind: 'needs_credentials'; message?: string }
  | { kind: 'error'; status: number | null; message: string; stale?: UsageSnapshot }

export type DateWindow = {
  /** The site's today, `YYYY-MM-DD`. */
  today: string
  /** Monday of the site's current week, `YYYY-MM-DD`. */
  weekStart: string
  /** First day of the site's current month. */
  monthStart: string
}

// ---- dates ----

const dateFormatters = new Map<string, Intl.DateTimeFormat>()

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      numberingSystem: 'latn'
    })
    dateFormatters.set(timeZone, formatter)
  }
  return formatter
}

/** The calendar date at `ms` in `timeZone`, `YYYY-MM-DD`. */
export function siteDate(ms: number, timeZone: string = SITE_TIME_ZONE): string {
  const parts = dateFormatter(timeZone).formatToParts(new Date(ms))
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** The Monday of the week that contains `date`; both are `YYYY-MM-DD`.
 *  Weeks run Monday 00:00 to Sunday 24:00, so Sunday steps back six days. */
export function weekStartOf(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(ms)) return date
  // getUTCDay(): 0 = Sunday .. 6 = Saturday; a Monday steps back 0 days.
  const back = (new Date(ms).getUTCDay() + 6) % 7
  return new Date(ms - back * 86_400_000).toISOString().slice(0, 10)
}

/** Today, the week's Monday and the month's first day for the instant `now`. */
export function dateWindow(now: number, timeZone: string = SITE_TIME_ZONE): DateWindow {
  const today = siteDate(now, timeZone)
  return {
    today,
    weekStart: weekStartOf(today),
    monthStart: `${today.slice(0, 7)}-01`
  }
}

/** The earlier of the month's first day and the week's Monday: a week that spans two
 *  months needs its earlier days as well, or the week window would start short. */
export function reportStart(window: DateWindow): string {
  return window.weekStart < window.monthStart ? window.weekStart : window.monthStart
}

/** `reset_at` (ISO instant, or a bare date) as a site date; null when unreadable. */
export function resetDateAt(raw: unknown, timeZone: string = SITE_TIME_ZONE): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? siteDate(ms, timeZone) : null
}

// ---- formatting ----

export function formatMoney(value: number): string {
  const amount = Number.isFinite(value) ? value : 0
  return `¥${amount.toFixed(2)}`
}

export function formatPercent(percent: number | null): string | null {
  return percent === null || !Number.isFinite(percent) ? null : `${percent.toFixed(1)}%`
}

/** A Progress value: percent clamped to 0..100. */
export function clampPercent(percent: number | null): number {
  if (percent === null || !Number.isFinite(percent)) return 0
  return Math.min(100, Math.max(0, percent))
}

const TOKEN_UNITS = ['', 'K', 'M', 'G', 'T', 'P']

/** 1_238_345_598 → `1.24G`; 12_345 → `12.3K`; 999 → `999`. */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  let scaled = value
  let unit = 0
  while (scaled >= 1000 && unit < TOKEN_UNITS.length - 1) {
    scaled /= 1000
    unit += 1
  }
  const digits = scaled >= 10 ? 1 : 2
  const text = scaled.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d)0$/, '$1')
  return `${text}${TOKEN_UNITS[unit]}`
}

export function formatCount(value: number): string {
  const count = Number.isFinite(value) ? Math.round(value) : 0
  return count.toLocaleString('en-US')
}

/** `月度额度 ¥1050.00 · 额度重置 2027-01-01`, or `月度额度未设置`. */
export function budgetLine(account: UsageSnapshot['account']): string {
  if (account.budget === null) return '月度额度未设置'
  const reset = account.resetDate ? ` · 额度重置 ${account.resetDate}` : ''
  return `月度额度 ${formatMoney(account.budget)}${reset}`
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

// ---- snapshot ----

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) record[key] = entry
  return record
}

function numOr(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = numOr(value, Number.NaN)
  return Number.isFinite(parsed) ? parsed : null
}

export type BuildSnapshotInput = {
  now: number
  account: unknown
  /** `/api/analytics/console/usage` rows for the month to date. */
  monthUsage: unknown
  leaderboard: unknown
  /** `/api/leaderboard` rows for the current week (Monday to today). */
  weekLeaderboard: unknown
  monthLeaderboard: unknown
  /** The signed-in account's username, to find its leaderboard row. */
  username?: string
  timeZone?: string
}

/** Turns raw `/api/account`, `/api/analytics/console/usage` and `/api/leaderboard`
 *  answers into the one object the panel renders. */
export function buildSnapshot(input: BuildSnapshotInput): UsageSnapshot {
  const window = dateWindow(input.now, input.timeZone)

  const rawAccount = asRecord(input.account)
  const spend = Math.max(0, numOr(rawAccount.spend_rmb))
  const budget = numberOrNull(rawAccount.budget_rmb)
  const usedPercent =
    budget !== null && budget > 0 ? round1((spend / budget) * 100) : null

  const usagePayload = asRecord(input.monthUsage).rows
  const rows: unknown[] = Array.isArray(usagePayload) ? usagePayload : []

  // Every row carries a date and its own totals, so one answer feeds both breakdowns
  // and the today/month totals in all three windows: today, the site week (Monday on)
  // and the month to date.
  type UsageRow = {
    date: string
    model: string
    client: string
    spend: number
    tokens: number
    calls: number
  }
  const rawRows: UsageRow[] = []
  const usageRows: UsageRow[] = []
  for (const row of rows) {
    const record = asRecord(row)
    const date = typeof record.date === 'string' ? record.date.trim() : ''
    const model = typeof record.model === 'string' ? record.model.trim() : ''
    const client = typeof record.client === 'string' ? record.client.trim() : ''
    const spend = Math.max(0, numOr(record.cost))
    const tokens = Math.max(0, numOr(record.tokens))
    const calls = Math.max(0, numOr(record.calls))
    const entry: UsageRow = { date, model, client, spend, tokens, calls }
    // Totals include every raw row; only the breakdowns skip blank or ¥0.00 lines.
    rawRows.push(entry)
    if ((!model && !client) || spend < 0.005) continue
    usageRows.push(entry)
  }

  const sumRows = (inside: UsageRow[]): { spend: number; tokens: number; requests: number } => {
    let spend = 0
    let tokens = 0
    let requests = 0
    for (const row of inside) {
      spend += row.spend
      tokens += row.tokens
      requests += row.calls
    }
    return { spend, tokens, requests }
  }
  const todayTotals = sumRows(rawRows.filter((row) => row.date === window.today))
  const monthTotals = sumRows(
    rawRows.filter((row) => row.date >= window.monthStart && row.date <= window.today)
  )

  /** Rows from `startDate` to today; a null `startDate` means the whole answer. */
  const withinWindow = (startDate: string | null): UsageRow[] =>
    startDate === null
      ? usageRows
      : usageRows.filter((row) => row.date >= startDate && row.date <= window.today)

  /** One name's rows summed, highest spend first. */
  const groupBy = (
    inside: UsageRow[],
    key: 'model' | 'client'
  ): [string, { spend: number; tokens: number }][] => {
    const totals = new Map<string, { spend: number; tokens: number }>()
    for (const row of inside) {
      const name = row[key]
      if (!name) continue
      const entry = totals.get(name) ?? { spend: 0, tokens: 0 }
      entry.spend += row.spend
      entry.tokens += row.tokens
      totals.set(name, entry)
    }
    return [...totals.entries()].sort((a, b) => b[1].spend - a[1].spend)
  }

  /** Models of one window, highest spend first, capped at 5 plus `其他`. */
  const modelShares = (startDate: string | null): ModelShare[] => {
    const grouped = groupBy(withinWindow(startDate), 'model')
    const total = grouped.reduce((sum, [, entry]) => sum + entry.spend, 0)
    const base = total > 0 ? total : 1
    const top = grouped.slice(0, 5)
    const tail = grouped.slice(5).reduce((sum, [, entry]) => sum + entry.spend, 0)
    const list: ModelShare[] = top.map(([name, entry]) => ({
      name,
      spend: entry.spend,
      share: round1((entry.spend / base) * 100)
    }))
    if (tail > 0) list.push({ name: '其他', spend: tail, share: round1((tail / base) * 100) })
    return list
  }

  const models: ModelShares = {
    today: modelShares(window.today),
    week: modelShares(window.weekStart),
    // Bounded by the month: a week that spans two months also returns last month's rows.
    month: modelShares(window.monthStart)
  }

  /** Callers of one window, highest spend first, capped at 5 plus `其他`,
   *  each with its share of that window's spend and of its tokens. */
  const clientShares = (startDate: string | null): ClientShare[] => {
    const grouped = groupBy(withinWindow(startDate), 'client')
    const spendTotal = grouped.reduce((sum, [, entry]) => sum + entry.spend, 0)
    const tokenTotal = grouped.reduce((sum, [, entry]) => sum + entry.tokens, 0)
    const spendBase = spendTotal > 0 ? spendTotal : 1
    const tokenBase = tokenTotal > 0 ? tokenTotal : 1
    const share = (name: string, entry: { spend: number; tokens: number }): ClientShare => ({
      name,
      spend: entry.spend,
      tokens: entry.tokens,
      spendShare: round1((entry.spend / spendBase) * 100),
      tokenShare: round1((entry.tokens / tokenBase) * 100)
    })
    const top = grouped.slice(0, 5)
    const tail = grouped
      .slice(5)
      .reduce(
        (sum, [, entry]) => ({
          spend: sum.spend + entry.spend,
          tokens: sum.tokens + entry.tokens
        }),
        { spend: 0, tokens: 0 }
      )
    const list = top.map(([name, entry]) => share(name, entry))
    if (tail.spend > 0) list.push(share('其他', tail))
    return list
  }

  const clients: ClientShares = {
    today: clientShares(window.today),
    week: clientShares(window.weekStart),
    month: clientShares(window.monthStart)
  }

  const username = (input.username ?? '').trim()
  const rank: RankSummary = {
    today: boardSummary(input.leaderboard, username),
    week: boardSummary(input.weekLeaderboard, username),
    month: boardSummary(input.monthLeaderboard, username)
  }

  return {
    fetchedAt: input.now,
    account: {
      spend,
      budget,
      usedPercent,
      resetDate: resetDateAt(rawAccount.reset_at, input.timeZone)
    },
    today: {
      tokens: todayTotals.tokens,
      spend: todayTotals.spend
    },
    month: {
      startDate: window.monthStart,
      endDate: window.today,
      requests: monthTotals.requests,
      tokens: monthTotals.tokens,
      spend: monthTotals.spend
    },
    models,
    clients,
    rank
  }
}

type BoardEntry = { username: string; tokens: number; spend: number }

/** Ranks the account by tokens and by spend within one leaderboard answer. */
function boardSummary(raw: unknown, username: string): BoardSummary {
  const payload = asRecord(raw).leaderboard
  const rows: unknown[] = Array.isArray(payload) ? payload : []
  const entries: BoardEntry[] = rows.map((row) => {
    const record = asRecord(row)
    return {
      username: typeof record.username === 'string' ? record.username.trim().toLowerCase() : '',
      tokens: Math.max(0, numOr(record.total_tokens)),
      spend: Math.max(0, numOr(record.total_spend))
    }
  })
  const wanted = username.trim().toLowerCase()
  const ownIndex = wanted ? entries.findIndex((entry) => entry.username === wanted) : -1
  const rankFor = (pick: (entry: BoardEntry) => number): number | null => {
    if (ownIndex < 0) return null
    const order = entries.map((entry, index) => ({ entry, index }))
    // Ties keep the site's own row order, so the rank matches the visible list.
    order.sort((a, b) => pick(b.entry) - pick(a.entry) || a.index - b.index)
    return order.findIndex((item) => item.index === ownIndex) + 1
  }
  return {
    total: entries.length,
    tokens: ownIndex >= 0 ? entries[ownIndex].tokens : null,
    spend: ownIndex >= 0 ? entries[ownIndex].spend : null,
    tokenRank: rankFor((entry) => entry.tokens),
    spendRank: rankFor((entry) => entry.spend)
  }
}

/** True when `value` looks like a snapshot this build wrote (cached in plugin storage). */
export function isSnapshot(value: unknown): value is UsageSnapshot {
  const record = asRecord(value)
  const account = asRecord(record.account)
  const month = asRecord(record.month)
  return (
    typeof record.fetchedAt === 'number' &&
    typeof account.spend === 'number' &&
    (account.budget === null || typeof account.budget === 'number') &&
    typeof asRecord(record.today).tokens === 'number' &&
    typeof asRecord(record.today).spend === 'number' &&
    typeof month.startDate === 'string' &&
    ['models', 'clients'].every((field) =>
      ['today', 'week', 'month'].every((key) => {
        const list = asRecord(asRecord(record)[field])[key]
        return (
          Array.isArray(list) && list.every((entry) => typeof asRecord(entry).name === 'string')
        )
      })
    )
  )
}
