import { authedGet } from './http'
import type { ReadReimbursementClaim } from './types'

/**
 * 报销单列表(M3)。
 *
 * 默认只返回 `active`;传 `includeVoided` 时连已撤销的一并返回 —— 撤销单
 * 留在服务端作审计与覆盖链对照,不物理删除。
 *
 * 到账流水不在这里:它们是普通交易,通过 `reimbursement_claim_sync_id`
 * 关联到单据,要走 `/read/workspace/transactions`。
 */
export async function fetchReimbursementClaims(
  token: string,
  ledgerId: string,
  options?: { includeVoided?: boolean }
): Promise<ReadReimbursementClaim[]> {
  const query = new URLSearchParams()
  if (options?.includeVoided) query.set('include_voided', 'true')
  const suffix = query.toString() ? `?${query.toString()}` : ''
  const rows = await authedGet<ReadReimbursementClaim[]>(
    `/read/ledgers/${encodeURIComponent(ledgerId)}/reimbursement-claims${suffix}`,
    token
  )
  return Array.isArray(rows) ? rows : []
}
