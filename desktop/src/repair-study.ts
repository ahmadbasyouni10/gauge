// Original writing totals include calls from failed attempts. The later run has separate grades.
export const repairStudy = {
  firstDate: '2026-12-13',
  secondDate: '2026-12-15',
  rows: [
    {
      client: 'OpenCode', model: 'Qwen3.5 9B', quant: 'Q4_K_M',
      tokens: 14764, writingMs: 284794.929, solved: 0, attempts: 10,
      followupSolved: 2, followupAttempts: 10,
    },
    {
      client: 'OpenCode', model: 'Qwen4 35B A3B', quant: 'IQ3_XXS',
      tokens: 8878, writingMs: 250449.558, solved: 6, attempts: 10,
      followupSolved: 6, followupAttempts: 10,
    },
    {
      client: 'Aider', model: 'Qwen3.5 9B', quant: 'Q4_K_M',
      tokens: 7209, writingMs: 134744.609, solved: 0, attempts: 10,
      followupSolved: 0, followupAttempts: 10,
    },
    {
      client: 'Aider', model: 'Qwen4 35B A3B', quant: 'IQ3_XXS',
      tokens: 3676, writingMs: 103330.121, solved: 5, attempts: 10,
      followupSolved: 4, followupAttempts: 10,
    },
  ],
} as const

for (const row of repairStudy.rows) Object.freeze(row)
Object.freeze(repairStudy.rows)
Object.freeze(repairStudy)
