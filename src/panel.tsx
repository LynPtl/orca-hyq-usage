// No build step: Orca strips the types and compiles the JSX when the panel loads.
// The panel renders what one worker request answers; it never does HTTP itself.
import {
  atom,
  Badge,
  Button,
  Callout,
  Heading,
  Input,
  KeyValue,
  Link,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type OrcaNode,
  type PanelContext,
  type Tone
} from 'orca'
import {
  budgetLine,
  clampPercent,
  formatCompactTokens,
  formatCount,
  formatMoney,
  formatPercent,
  type BoardSummary,
  type ClientShare,
  type ModelShare,
  type UsageResult,
  type UsageSnapshot
} from './model'

const SITE_URL = 'https://ohmyai.hyqubit.com/dashboard'
/** A visible panel refreshes at most this often. */
const REFRESH_MS = 5 * 60_000
/** How often the panel checks whether it is visible and due; no network unless both hold. */
const TICK_MS = 30_000
const REQUEST_TIMEOUT_MS = 45_000
/** A transient failure retries itself after these delays, while the panel stays visible. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000]

const snapshot = atom<UsageSnapshot | null>(null)
const loading = atom(false)
/** 0 when no retry is scheduled, else the attempt number. */
const retrying = atom(0)
const needsCredentials = atom(false)
const authMessage = atom<string | null>(null)
const failure = atom<{ status: number | null; message: string } | null>(null)
const formUsername = atom('')
/** Kept in memory for the one save request, then cleared; never persisted or rendered. */
const formPassword = atom('')
const formApiKey = atom('')
const formBusy = atom(false)
const formError = atom<string | null>(null)
/** Each block shows one window; today is the narrowest and the default. */
const modelWindow = atom('today')
const clientWindow = atom('today')
const rankWindow = atom('today')

let lastFetchedAt = 0
let panelSignal: AbortSignal | undefined
let retryTimer: number | undefined
let retryAttempt = 0
let panelVisible = () => true

function applyResult(result: UsageResult): void {
  lastFetchedAt = Date.now()
  if (result.kind === 'ok') {
    set(snapshot, result.snapshot)
    set(needsCredentials, false)
    set(authMessage, null)
    set(failure, null)
    resetRetry()
    return
  }
  if (result.kind === 'needs_credentials') {
    set(needsCredentials, true)
    set(authMessage, result.message ?? null)
    set(failure, null)
    resetRetry()
    return
  }
  set(failure, { status: result.status, message: result.message })
  if (result.stale) set(snapshot, result.stale)
  if (isTransient(result)) scheduleRetry()
  else resetRetry()
}

/** A connection error, a timeout, rate limiting or a server error may clear up on its own. */
function isTransient(problem: { status: number | null }): boolean {
  return problem.status === null || problem.status === 429 || problem.status >= 500
}

function cancelRetry(): void {
  if (retryTimer === undefined) return
  clearTimeout(retryTimer)
  retryTimer = undefined
}

function resetRetry(): void {
  cancelRetry()
  retryAttempt = 0
  set(retrying, 0)
}

function scheduleRetry(): void {
  if (retryAttempt >= RETRY_DELAYS_MS.length) {
    set(retrying, 0)
    return
  }
  const delay = RETRY_DELAYS_MS[retryAttempt]
  retryAttempt += 1
  set(retrying, retryAttempt)
  cancelRetry()
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    if (panelVisible()) void refresh()
  }, delay)
}

async function refresh(): Promise<void> {
  if (read(loading)) return
  cancelRetry()
  set(loading, true)
  try {
    const result = await plugin.request('usage.get', undefined, {
      signal: panelSignal,
      timeoutMs: REQUEST_TIMEOUT_MS
    })
    applyResult(result)
  } catch (error) {
    if (panelSignal?.aborted) return
    set(failure, {
      status: null,
      message: error instanceof Error && error.message ? error.message : '无法读取用量'
    })
    scheduleRetry()
  } finally {
    set(loading, false)
  }
}

/** A press starts a fresh retry budget. */
function manualRefresh(): void {
  retryAttempt = 0
  set(retrying, 0)
  void refresh()
}

function openSite(): void {
  void shell.openExternal(SITE_URL)
}

async function switchAccount(): Promise<void> {
  try {
    const result = await plugin.request('usage.clearCredentials', undefined, {
      signal: panelSignal,
      timeoutMs: 10_000
    })
    applyResult(result)
  } catch (error) {
    set(failure, {
      status: null,
      message: error instanceof Error && error.message ? error.message : '无法清除已保存的账号'
    })
  }
}

async function saveCredentials(): Promise<void> {
  if (read(formBusy)) return
  const username = read(formUsername).trim()
  const password = read(formPassword)
  const apiKey = read(formApiKey).trim()
  if (!username) {
    set(formError, '请输入用户名')
    return
  }
  if (!password && !apiKey) {
    set(formError, '请输入密码或 API Key')
    return
  }
  set(formBusy, true)
  set(formError, null)
  try {
    const result = await plugin.request(
      'usage.saveCredentials',
      { username, password, apiKey },
      { signal: panelSignal, timeoutMs: REQUEST_TIMEOUT_MS }
    )
    applyResult(result)
    if (result.kind !== 'needs_credentials') {
      set(formPassword, '')
      set(formApiKey, '')
    }
  } catch (error) {
    set(formError, error instanceof Error && error.message ? error.message : '保存失败')
  } finally {
    set(formBusy, false)
  }
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  panelSignal = ctx.signal
  panelVisible = () => read(ctx.visible)
  resetRetry()
  void refresh()
  const timer = setInterval(() => {
    if (!read(ctx.visible)) return
    if (read(loading) || read(needsCredentials)) return
    if (retryTimer !== undefined) return
    if (read(retrying) > 0) {
      void refresh()
      return
    }
    if (Date.now() - lastFetchedAt < REFRESH_MS) return
    retryAttempt = 0
    void refresh()
  }, TICK_MS)
  ctx.subscriptions.push({
    dispose: () => {
      clearInterval(timer)
      cancelRetry()
    }
  })
}

function ClientList(props: { clients: ClientShare[] }) {
  if (props.clients.length === 0) {
    return (
      <Text size="xs" muted>
        该区间还没有调用端用量
      </Text>
    )
  }
  return (
    <Stack gap="sm">
      {props.clients.map((client) => (
        <Stack key={client.name} gap="none">
          <Row justify="between" gap="xs">
            <Text size="sm" truncate>
              {client.name}
            </Text>
            <Text size="xs" muted>
              {`${formatMoney(client.spend)} · ${client.spendShare.toFixed(1)}%`}
            </Text>
          </Row>
          <Row justify="between" gap="xs">
            <Text size="xs" muted>
              Tokens
            </Text>
            <Text size="xs" muted>
              {`${formatCompactTokens(client.tokens)} · ${client.tokenShare.toFixed(1)}%`}
            </Text>
          </Row>
        </Stack>
      ))}
    </Stack>
  )
}

function SectionTitle(props: { title: string; hint?: string }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Text size="sm" weight="semibold">
        {props.title}
      </Text>
      {props.hint ? (
        <Text size="xs" muted>
          {props.hint}
        </Text>
      ) : null}
    </Row>
  )
}

/** `2 / 56` when the account is on the board, `— / 56` when the answer did not include it. */
function rankText(rank: number | null, board: BoardSummary): string {
  if (rank !== null) return `${rank} / ${board.total}`
  return board.total > 0 ? `— / ${board.total}` : '—'
}

/** The account's two ranks for one window. */
function RankBoard(props: { board: BoardSummary }) {
  return (
    <Stack gap="none">
      <Row justify="between" align="center" gap="sm">
        <Text size="sm">Token 排名</Text>
        <Text size="sm" muted>
          {rankText(props.board.tokenRank, props.board)}
        </Text>
      </Row>
      <Row justify="between" align="center" gap="sm">
        <Text size="sm">花费排名</Text>
        <Text size="sm" muted>
          {rankText(props.board.spendRank, props.board)}
        </Text>
      </Row>
    </Stack>
  )
}

/** The three-window switcher shared by the model, caller and leaderboard blocks. */
function WindowTabs(props: {
  label: string
  value: string
  onChange: (next: string) => void
  today: OrcaNode
  week: OrcaNode
  month: OrcaNode
}) {
  return (
    <Tabs label={props.label} value={props.value} onChange={props.onChange}>
      <Tab value="today" label="今日">
        {props.today}
      </Tab>
      <Tab value="week" label="本周">
        {props.week}
      </Tab>
      <Tab value="month" label="本月">
        {props.month}
      </Tab>
    </Tabs>
  )
}

/** The window's models, highest spend first, each with its share of the window. */
function ModelList(props: { models: ModelShare[] }) {
  if (props.models.length === 0) {
    return (
      <Text size="xs" muted>
        该区间还没有模型用量
      </Text>
    )
  }
  return (
    <Stack gap="sm">
      {props.models.map((model) => (
        <Stack key={model.name} gap="none">
          <Row justify="between" gap="xs">
            <Text size="sm" truncate>
              {model.name}
            </Text>
            <Text size="xs" muted>
              {`${formatMoney(model.spend)} · ${model.share.toFixed(1)}%`}
            </Text>
          </Row>
          <Progress
            label={`${model.name} 占比`}
            labelHidden
            value={Math.min(100, Math.max(0, model.share))}
          />
        </Stack>
      ))}
    </Stack>
  )
}

function CredentialsView() {
  const busy = read(formBusy)
  const message = read(authMessage)
  const error = read(formError)
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Heading level={2}>连接 HYQ AI</Heading>
        <Text size="sm" muted>
          账号、密码和 API Key 只保存在本机插件的加密凭据里，不会写入代码、日志或面板文本。
        </Text>
      </Stack>
      {message || error ? (
        <Callout tone="danger" title="登录失败">
          <Text size="sm">{message ?? error}</Text>
        </Callout>
      ) : null}
      <Input
        label="用户名"
        value={read(formUsername)}
        placeholder="HYQ 账号"
        disabled={busy}
        onChange={(value) => set(formUsername, value)}
      />
      <Input
        label="密码"
        type="password"
        value={read(formPassword)}
        disabled={busy}
        onChange={(value) => set(formPassword, value)}
        onSubmit={() => void saveCredentials()}
      />
      <Input
        label="API Key（可选）"
        type="password"
        value={read(formApiKey)}
        placeholder="不填则用账号密码登录"
        disabled={busy}
        onChange={(value) => set(formApiKey, value)}
        onSubmit={() => void saveCredentials()}
      />
      <Button onPress={() => void saveCredentials()} disabled={busy}>
        {busy ? '正在登录…' : '保存并读取'}
      </Button>
      <Text size="xs" muted>
        密码和 API Key 至少填一项。API Key 优先；未填或失效时回退账号密码登录，成功后自动保存
        API Key。
      </Text>
      <Text size="xs" muted>
        API Key 可在网站「API 接入」复制；数据来自 ohmyai.hyqubit.com，只用于读取你自己的用量。
      </Text>
    </Stack>
  )
}

function FailureNotice(props: {
  problem: { status: number | null; message: string }
  retrying: number
}) {
  const prefix = props.problem.status ? `HTTP ${props.problem.status} · ` : ''
  return (
    <Callout tone="danger" title="读取失败">
      <Stack gap="xs">
        <Text size="sm">{`${prefix}${props.problem.message}`}</Text>
        {props.retrying > 0 ? (
          <Text size="xs" muted>
            {`已安排自动重试（第 ${props.retrying}/${RETRY_DELAYS_MS.length} 次）`}
          </Text>
        ) : null}
        <Link onPress={openSite}>打开 HYQ AI</Link>
      </Stack>
    </Callout>
  )
}

function UsageView(props: {
  value: UsageSnapshot
  problem: { status: number | null; message: string } | null
  busy: boolean
  retrying: number
}) {
  const { value } = props
  const percent = value.account.usedPercent
  const percentText = formatPercent(percent)
  const tone: Tone =
    percent === null ? 'neutral' : percent > 100 ? 'danger' : percent >= 80 ? 'warning' : 'accent'
  return (
    <Stack gap="md">
      <Stack gap="sm">
        <Row justify="between" align="end" gap="sm">
          <Stack gap="none">
            <Text size="xs" muted>
              本月支出
            </Text>
            <Row gap="xs" align="end">
              <Heading level={2}>{formatMoney(value.account.spend)}</Heading>
              {value.account.budget !== null ? (
                <Text size="xs" muted>
                  {`/ ${formatMoney(value.account.budget)}`}
                </Text>
              ) : null}
            </Row>
          </Stack>
          <Stack gap="xs" align="end">
            <Badge tone={tone}>
              {percentText ? `已用 ${percentText}` : '未设额度'}
            </Badge>
            <Button
              size="sm"
              variant="outline"
              icon="open-external"
              tooltip="在浏览器中打开 HYQ AI 用量网站"
              onPress={openSite}
            >
              打开网站
            </Button>
          </Stack>
        </Row>
        {percent !== null ? (
          <Progress label="额度使用" labelHidden value={clampPercent(percent)} />
        ) : null}
        <Text size="xs" muted>
          {budgetLine(value.account)}
        </Text>
      </Stack>

      <KeyValue
        items={[
          { label: '今日 Tokens', value: formatCompactTokens(value.today.tokens) },
          { label: '今日支出', value: formatMoney(value.today.spend) },
          { label: '本月调用', value: formatCount(value.month.requests) },
          { label: '本月 Tokens', value: formatCompactTokens(value.month.tokens) }
        ]}
      />

      <Separator />

      <Stack gap="sm">
        <SectionTitle title="按模型" />
        <WindowTabs
          label="模型区间"
          value={read(modelWindow)}
          onChange={(next) => set(modelWindow, next)}
          today={<ModelList models={value.models.today} />}
          week={<ModelList models={value.models.week} />}
          month={<ModelList models={value.models.month} />}
        />
      </Stack>

      <Separator />

      <Stack gap="sm">
        <SectionTitle title="按调用端" />
        <WindowTabs
          label="调用端区间"
          value={read(clientWindow)}
          onChange={(next) => set(clientWindow, next)}
          today={<ClientList clients={value.clients.today} />}
          week={<ClientList clients={value.clients.week} />}
          month={<ClientList clients={value.clients.month} />}
        />
      </Stack>

      <Separator />

      <Stack gap="sm">
        <SectionTitle title="站内排名" />
        <WindowTabs
          label="排名区间"
          value={read(rankWindow)}
          onChange={(next) => set(rankWindow, next)}
          today={<RankBoard board={value.rank.today} />}
          week={<RankBoard board={value.rank.week} />}
          month={<RankBoard board={value.rank.month} />}
        />
      </Stack>

      {props.problem ? <FailureNotice problem={props.problem} retrying={props.retrying} /> : null}

      <Separator />

      <Row justify="between" align="center" gap="xs">
        <Row gap="xs">
          <Button
            size="sm"
            variant="outline"
            icon="refresh"
            disabled={props.busy}
            onPress={manualRefresh}
          >
            {props.busy ? '刷新中…' : '刷新'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            tooltip="清除已保存的账号，重新填写"
            onPress={() => void switchAccount()}
          >
            更换账号
          </Button>
        </Row>
        <Text size="xs" muted>
          {props.problem ? '缓存 · ' : ''}
          <RelativeTime at={value.fetchedAt} format="short" /> 更新
        </Text>
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const value = read(snapshot)
  const creds = read(needsCredentials)
  const busy = read(loading)
  const problem = read(failure)
  const retryingCount = read(retrying)

  if (creds) return <CredentialsView />
  if (value === null) {
    if (problem) {
      return (
        <Stack gap="md">
          <FailureNotice problem={problem} retrying={retryingCount} />
          <Button
            size="sm"
            variant="outline"
            icon="refresh"
            disabled={busy}
            onPress={manualRefresh}
          >
            {busy ? '刷新中…' : '重试'}
          </Button>
        </Stack>
      )
    }
    return (
      <Row gap="xs" align="center">
        {busy ? <Spinner label="正在读取用量" /> : null}
        <Text size="sm" muted>
          正在读取用量…
        </Text>
      </Row>
    )
  }
  return <UsageView value={value} problem={problem} busy={busy} retrying={retryingCount} />
}
