// `orca plugin check` renders the panel once per scenario with a stand-in worker answer.
import { defineCheck } from 'orca/testing'
import { sampleSnapshot } from './sample'

const ready = sampleSnapshot()
const overBudget = sampleSnapshot({
  account: {
    spend: 1234.8,
    budget: 1050,
    usedPercent: 117.6,
    resetDate: '2027-01-01'
  }
})

export default defineCheck({
  首次打开: {
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials' })
    }
  },
  登录失败: {
    requests: {
      'usage.get': () => ({ kind: 'needs_credentials', message: '账号或密码错误' })
    }
  },
  API_Key_失效: {
    requests: {
      'usage.get': () => ({
        kind: 'needs_credentials',
        message: 'API Key 无效或已过期，请重新填写'
      })
    }
  },
  有数据: {
    requests: {
      'usage.get': () => ({ kind: 'ok', snapshot: ready })
    }
  },
  超出额度: {
    requests: {
      'usage.get': () => ({ kind: 'ok', snapshot: overBudget })
    }
  },
  不在榜: {
    requests: {
      'usage.get': () => ({
        kind: 'ok',
        snapshot: sampleSnapshot({
          rank: {
            today: {
              total: 107,
              tokens: null,
              spend: null,
              tokenRank: null,
              spendRank: null
            },
            month: ready.rank.month,
            week: ready.rank.week
          }
        })
      })
    }
  },
  读取失败: {
    requests: {
      'usage.get': () => ({
        kind: 'error',
        status: 503,
        message: '服务暂不可用',
        stale: ready
      })
    }
  }
})
