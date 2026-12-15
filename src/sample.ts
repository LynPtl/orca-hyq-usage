// A realistic snapshot for src/panel.test.tsx and src/panel.check.ts. Not imported by the
// panel or the worker, so it never reaches Orca at runtime.
import type { UsageSnapshot } from './model'

/** Everything the panel draws, all values already in yuan. */
export function sampleSnapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  const snapshot: UsageSnapshot = {
    fetchedAt: Date.parse('2026-12-09T07:50:00Z'),
    account: {
      spend: 105.35,
      budget: 1050,
      usedPercent: 10,
      resetDate: '2027-01-01'
    },
    today: { tokens: 214_000_000, spend: 20.86 },
    month: {
      startDate: '2026-12-01',
      endDate: '2026-12-09',
      requests: 8357,
      tokens: 1_238_345_598,
      spend: 103.6
    },
    models: {
      today: [
        { name: 'deepseek/deepseek-flash', spend: 12.4, share: 62.0 },
        { name: 'qwen/qwen-max', spend: 7.6, share: 38.0 }
      ],
      week: [
        { name: 'deepseek/deepseek-flash', spend: 28.9, share: 51.2 },
        { name: 'deepseek/deepseek-chat', spend: 18.4, share: 32.6 },
        { name: 'qwen/qwen-max', spend: 9.1, share: 16.2 }
      ],
      month: [
        { name: 'deepseek/deepseek-flash', spend: 44.8, share: 43.2 },
        { name: 'deepseek/deepseek-chat', spend: 28.7, share: 27.7 },
        { name: 'qwen/qwen-max', spend: 11.2, share: 10.8 },
        { name: '其他', spend: 6.3, share: 6.1 }
      ]
    },
    clients: {
      today: [
        { name: 'OMP', spend: 8.4, tokens: 120_000_000, spendShare: 47.5, tokenShare: 45.2 },
        { name: 'Pi', spend: 6.2, tokens: 100_000_000, spendShare: 35.0, tokenShare: 37.7 },
        {
          name: 'DeepSeek Harness',
          spend: 3.1,
          tokens: 45_000_000,
          spendShare: 17.5,
          tokenShare: 17.0
        }
      ],
      week: [
        { name: 'OMP', spend: 24.6, tokens: 320_000_000, spendShare: 45.8, tokenShare: 46.9 },
        { name: 'Pi', spend: 20.1, tokens: 260_000_000, spendShare: 37.4, tokenShare: 38.1 },
        {
          name: 'DeepSeek Harness',
          spend: 9.0,
          tokens: 102_000_000,
          spendShare: 16.8,
          tokenShare: 15.0
        }
      ],
      month: [
        { name: 'OMP', spend: 46.2, tokens: 612_000_000, spendShare: 44.6, tokenShare: 47.7 },
        { name: 'Pi', spend: 38.4, tokens: 470_000_000, spendShare: 37.1, tokenShare: 36.6 },
        {
          name: 'DeepSeek Harness',
          spend: 16.2,
          tokens: 180_000_000,
          spendShare: 15.6,
          tokenShare: 14.0
        },
        { name: '其他', spend: 2.8, tokens: 21_000_000, spendShare: 2.7, tokenShare: 1.6 }
      ]
    },
    rank: {
      today: {
        total: 56,
        tokens: 206_909_282,
        spend: 18.9,
        tokenRank: 2,
        spendRank: 9
      },
      week: {
        total: 78,
        tokens: 612_000_000,
        spend: 46.2,
        tokenRank: 3,
        spendRank: 7
      },
      month: {
        total: 100,
        tokens: 1_288_818_564,
        spend: 107.8,
        tokenRank: 4,
        spendRank: 8
      }
    }
  }
  return { ...snapshot, ...overrides }
}
