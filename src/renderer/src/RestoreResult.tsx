import type { RestoreReport } from '../../shared/types'

export function restoreSummary(report: RestoreReport): string {
  const restored = report.rows.filter((row) => row.status === 'restored').length
  const failed = report.rows.filter((row) => row.status === 'mismatch')
  if (failed.length === 0) return `All set. ${restored} settings restored.`
  return `${restored} settings restored. These didn't come back: ${failed.map((row) => row.label).join(', ')}.`
}
