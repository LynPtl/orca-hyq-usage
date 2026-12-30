// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { UsageResult } from './model'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Every number the panel draws, from one worker round trip. */
    'usage.get': { output: UsageResult }
    /** Validates the API key first, then the password fallback; stores accepted values in orca.secrets. */
    'usage.saveCredentials': {
      input: { username: string; password: string; apiKey?: string }
      output: UsageResult
    }
    /** Deletes the stored username/password/apiKey and asks for them again. */
    'usage.clearCredentials': { output: UsageResult }
  }
}
