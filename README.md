# HYQ 用量

常驻 Orca 右侧栏的 HYQ AI（ohmyai.hyqubit.com）个人用量面板：本月支出与月度额度、本月模型拆分、今日站内排名。面板不联网，所有请求由插件自己的 worker（`trusted-worker`）发出。

## 显示内容

- **本月支出**：`/api/account` 的 `spend_rmb`（人民币，本月累计）；`budget_rmb` 是月度额度，`已用 = spend_rmb / budget_rmb`。`reset_at` 显示为「额度重置」日期。
- **今日 Tokens / 今日支出 / 本月调用 / 本月 Tokens**：由下面 `/api/analytics/console/usage` 的原始 `rows` 汇总：今日取 `date === 今天` 的行，本月取当月 1 日到今天（含）的行，分别累加 `cost`（人民币）、`tokens` 与 `calls`。合计在明细过滤之前按原始行求和，因此消费四舍五入为 ¥0.00 或缺少 `model` / `client` 的行仍计入总数；今日/本月窗口按站点时区 `Asia/Shanghai` 计算。
- **按模型 / 按调用端**：`/api/analytics/console/usage` 一次拿回 `rows`（起点取「当月 1 日」与「本周一」中较早的一个，以免跨月的周缺头几天），每行带 `date`、`model`、`client`。面板用 `rows[].date` 在本地切出今日、本周（周一起）与本月三个窗口，两块都用 Tabs 切换、默认今日。「按模型」按 `model` 汇总 `rows[].cost`；「按调用端」按 `client` 汇总（站点上的 `DeepSeek Harness`、`OMP` 等），同时显示消费与 Token 两项占比。占比分母取该窗口自身的合计，因此同一窗口内的占比之和为 100%；两块都是前 5 名 + 「其他」，消费四舍五入为 ¥0.00 或缺少名称的行不展示（只影响明细列表，不影响顶部合计）。
- **站内排名**：今日（`?days=1`）、本周（`start_date`=本周一、`end_date`=今天）与本月（`start_date`=当月 1 日、`end_date`=今天）三个窗口用 Tabs 切换，默认今日；每个窗口各显示 `Token 排名` 与 `花费排名`（`n / 总数`）。周按自然周计算（周一 00:00 至周日 24:00，按站点时区），周内只统计到今天。名次按 `total_tokens` / `total_spend` 降序找登录 `username` 的 `index + 1`；自己不在返回列表时显示 `— / 返回条数`（面板不再猜测榜单上限）。排名区不再重复展示 Tokens 与金额，它们只在统计行出现一次。
- 本月支出右侧有「打开网站」按钮，用系统默认浏览器打开 `https://ohmyai.hyqubit.com/dashboard`；浏览器已有 HYQ 登录会话时直接进入，否则到站点登录页。
- 打开时拉一次；可见时每 5 分钟自动刷新（面板隐藏时不发请求），底部有手动刷新和最后更新时间。
- 连接失败、超时、429 或 5xx 时自动重试，依次等 2/5/15 秒、最多 3 次；面板隐藏时暂停，回到可见后继续。401/403/404 等请求错误不重试，手动刷新会重置重试次数。

## 凭据

站点 API Key 是首选凭据。它和网站「API 接入」里复制、调用模型用的 `sk-...` 是同一个 Key；`/api/account`、`/api/analytics/*`、`/api/leaderboard` 都接受 `Authorization: Bearer <api key>`，因此保存后切页、worker 被回收或 Orca 重启都不需要重新登录。`/api/auth/me` 不使用 Bearer，排行榜要匹配自己的名次，所以用户名仍然保存。

站点已关闭直接密码接口 `/api/auth/login`（返回 410 `direct_password_login_disabled`），密码登录统一走 HYQ 统一登录（`/api/auth/sso/login` 跳转到 `id.hyqubit.com` 的 `hyq-account-login` 流程）。`usage.get` 按以下顺序工作：

1. 先读取 `orca.secrets`（OS keyring 加密）里的用户名与 `apiKey`，有 Key 就直接并行请求 5 个数据接口；
2. 没有 Key 或任一接口返回 401：删除失效 Key，用保存的用户名/密码走一次 HYQ 统一登录；成功后从 `/api/auth/me` 取得新的 `api_key` 写回 secrets，并重试本次数据；
3. 没有可用凭据或回退也失败：回到凭据表单显示原因。

首次打开、或凭据被清除时显示用户名、密码和可选的 API Key 表单。提交走 `usage.saveCredentials`：

- 填了 API Key：先调 `/api/account` 验证；通过则保存用户名 + API Key（若同时填写了密码也一并加密保存，供 Key 失效时回退），不再走 SSO；
- API Key 未填或验证返回 401：用填写的密码（或同一用户名下已保存的密码）走 HYQ 统一登录；成功后保存用户名、密码，以及 `/api/auth/me` 返回的 `api_key`；
- 失败则不改动已存凭据。

密码登录得到的 `api_key` 会立即持久化，所以升级前只保存了用户名/密码的账号，第一次刷新会静默走一次 SSO 并保存 Key，之后直接使用 Key。启用了二次验证（MFA）或只支持飞书登录的账号，在浏览器里登录网站后复制 API Key 填入即可在面板使用。凭据与 API Key 不写普通文件、不写日志、不返回给面板。

清除已存凭据（下次打开回到表单）：

```sh
orca plugin dev request local.hyq-usage usage.clearCredentials
```

## 金额口径

- 全站统一用**人民币（¥）**，面板不再做汇率换算。
- 账户卡取 `/api/account` 的 `spend_rmb` / `budget_rmb`，百分比只用这两个数；接口里遗留的美元 `spend` / `budget` 字段忽略。
- `/api/account` 的 `spend_rmb` / `budget_rmb`、`/api/analytics/*` 与 `/api/leaderboard` 的金额本身就是人民币，直接展示。
- 不做本地推算或插值：`spend_rmb` 由服务端逐步累加，面板只展示请求那一刻的值，并显示最后更新时间。
- 日期窗口按 `Asia/Shanghai` 计算（站点前端同样固定该时区），跨月/跨年由 `dateWindow` 处理。

## 自定义协议

`src/protocol.ts` 声明面板 ↔ worker 的请求；`usage.get` 一次返回面板渲染所需的完整快照，失败时附带上一次成功缓存（`storage:own`）以便继续显示；`usage.saveCredentials`、`usage.clearCredentials` 管理账号。快照类型与纯转换函数在 `src/model.ts`。

## 发布

`orca-plugin.json` 的 `version` 是发布版本号。PR 必须把它提升到高于最新 `vX.Y.Z` 标签（CI 会拒绝重复或回退的版本）；合入 `main` 后 `.github/workflows/release.yml` 自动创建 `vX.Y.Z` 标签和 GitHub Release，Orca 的安装与更新都以该标签为准。

`orca plugin validate/test/check` 需要本机安装 Orca CLI，GitHub 托管 runner 上没有，因此 CI 只做版本与标签发布；合并前请在本地跑完这三条，或接一个装了 Orca 的 self-hosted runner。

## 开发与校验

```sh
orca plugin validate .
npx tsc -p .
orca plugin test .                 # model / worker / panel 测试
orca plugin check .                # 渲染每个 src/panel.check.ts 场景
orca plugin dev load .             # 加载为开发插件（首次需 --approve <fingerprint>）
orca plugin dev request local.hyq-usage usage.get
orca plugin open local.hyq-usage --panel orca-hyq-usage
orca plugin shot local.hyq-usage --panel orca-hyq-usage --width 320
```

## 已知限制

- 今日/本月合计与两个明细列表共用同一份 `/api/analytics/console/usage` 行；合计包含全部原始行，明细会过滤零额行，因此明细金额之和可能略低于顶部合计。
- `budget_rmb` 为 `null` 或 `0` 时不计算百分比，显示「月度额度未设置」。
- 按模型只展示金额与占比，按调用端展示金额与 Token 占比；行的 `calls` 只计入顶部「本月调用」，不细分到模型或调用端。
- 未填写有效 API Key 时，启用了二次验证（MFA）或只支持飞书登录的账号无法通过密码自动回退，会停留在凭据表单；在网站「API 接入」复制 API Key 填入即可。
- 榜单只返回有限条数（实测今日 50 条、本月 107 条），自己不在其中时名次显示 `— / 返回条数`：既可能是零用量，也可能是排在返回条数之后，面板无法区分。
- 3 次自动重试都失败后回到 5 分钟周期；再点「刷新」会重新获得 3 次重试。
- 周一当天打开面板时，本周榜与今日榜的时间窗口相同，两块数字会一样；随周内用量累积才拉开差异。

## 许可证

MIT，见 [LICENSE](LICENSE)。
