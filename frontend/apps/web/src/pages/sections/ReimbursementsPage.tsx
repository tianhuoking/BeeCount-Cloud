import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  ApiError,
  createReimbursementClaim,
  createTransaction,
  deleteTransaction,
  fetchReimbursementClaims,
  fetchWorkspaceAccounts,
  fetchWorkspaceMembers,
  fetchWorkspaceTransactions,
  updateReimbursementClaim,
  updateTransaction,
  type ReadReimbursementClaim,
  type WorkspaceAccount,
  type WorkspaceMember,
  type WorkspaceTransaction,
} from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import {
  ClaimsCard,
  PendingExpensesCard,
  ReimbursementClaimDetailDialog,
  ReimbursementRegisterDialog,
  baseAmount,
  type ClaimFormValues,
} from '@beecount/web-features'

import { useLedgerWrite } from '../../app/useLedgerWrite'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { localizeError } from '../../i18n/errors'
import { allocateByAmount } from '../../lib/reimbursementAllocation'

const PENDING_PAGE_SIZE = 200
const EPS = 1e-9

/** 金额统一保留两位(与手机端 _round2 一致),避免浮点尾巴进请求体。 */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 报销管理页(M5)—— 对齐手机端 pending_reimbursements_page.dart。
 *
 * 三段数据:
 *   - 待报销: reimbursement_status = 1 的 expense,勾选后登记到账
 *   - 报销单: /read/ledgers/{id}/reimbursement-claims(默认只返回 active)
 *   - 单据详情: 按 reimbursement_claim_sync_id 反查被覆盖的支出与到账流水
 *
 * ⚠ 登记到账在服务端是 3 组独立写(建单 → 建到账流水 → 逐笔改支出),
 *   不是单个快照事务。中途失败会留下半成品,此时页面提示用户到「已到账」
 *   里撤销该单据重来。之所以不合并:服务端写路由一次只接受一个实体变更。
 */
export function ReimbursementsPage() {
  const t = useT()
  const toast = useToast()
  const { token } = useAuth()
  const { activeLedgerId, currency } = useLedgers()
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()

  const bucket = activeLedgerId || '__none__'
  const [claims, setClaims] = usePageCache<ReadReimbursementClaim[]>(`claims:${bucket}:rows`, [])
  const [pending, setPending] = usePageCache<WorkspaceTransaction[]>(`claims:${bucket}:pending`, [])
  const [pendingTotal, setPendingTotal] = useState(0)
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [accounts, setAccounts] = useState<WorkspaceAccount[]>([])

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [registerOpen, setRegisterOpen] = useState(false)
  const [detailClaim, setDetailClaim] = useState<ReadReimbursementClaim | null>(null)
  const [detailRows, setDetailRows] = useState<WorkspaceTransaction[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t],
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t],
  )

  const refresh = useCallback(async () => {
    if (!activeLedgerId) {
      setClaims([])
      setPending([])
      setPendingTotal(0)
      return
    }
    try {
      const [claimRows, pendingPage, memberRows, accountRows] = await Promise.all([
        fetchReimbursementClaims(token, activeLedgerId),
        fetchWorkspaceTransactions(token, {
          ledgerId: activeLedgerId,
          txType: 'expense',
          reimbursementStatus: 1,
          limit: PENDING_PAGE_SIZE,
        }),
        fetchWorkspaceMembers(token),
        // 到账账户下拉:账户是账本级实体,只取当前账本的。
        fetchWorkspaceAccounts(token, { ledgerId: activeLedgerId, limit: 500 }),
      ])
      setClaims(claimRows)
      setPending(pendingPage.items)
      setPendingTotal(pendingPage.total)
      setMembers(memberRows)
      setAccounts(accountRows)
      // 选中的交易可能已被别处结清,丢掉不再存在的 id。
      const alive = new Set(pendingPage.items.map((tx) => tx.id))
      setSelectedIds((prev) => prev.filter((id) => alive.has(id)))
    } catch (err) {
      notifyError(err)
    }
    // setClaims / setPending 来自 usePageCache,引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, activeLedgerId, notifyError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useSyncRefresh(() => {
    void refresh()
  })

  const openDetail = useCallback(
    async (claim: ReadReimbursementClaim) => {
      setDetailClaim(claim)
      setDetailRows([])
      if (!activeLedgerId) return
      setDetailLoading(true)
      try {
        const page = await fetchWorkspaceTransactions(token, {
          ledgerId: activeLedgerId,
          reimbursementClaimSyncId: claim.sync_id,
          limit: 200,
        })
        setDetailRows(page.items)
      } catch (err) {
        notifyError(err)
      } finally {
        setDetailLoading(false)
      }
    },
    [token, activeLedgerId, notifyError],
  )

  const detailExpenses = useMemo(
    () => detailRows.filter((tx) => tx.tx_type === 'expense'),
    [detailRows],
  )
  const detailIncomes = useMemo(
    () => detailRows.filter((tx) => tx.tx_type === 'income'),
    [detailRows],
  )

  const togglePending = useCallback((txId: string) => {
    setSelectedIds((prev) =>
      prev.includes(txId) ? prev.filter((id) => id !== txId) : [...prev, txId],
    )
  }, [])

  const toggleAllPending = useCallback(() => {
    setSelectedIds((prev) => (prev.length === pending.length ? [] : pending.map((tx) => tx.id)))
  }, [pending])

  const submitRegister = useCallback(
    async (values: ClaimFormValues) => {
      if (!activeLedgerId) return
      const total = Number(values.totalReceived)
      const chosen = pending.filter((tx) => values.transactionIds.includes(tx.id))
      if (chosen.length === 0) {
        notifyError(new Error(t('reimbursements.error.selectRequired')))
        return
      }
      // 分摊顺序按 tx_index 升序 —— 服务端没有本地自增 id,用账本内索引
      // 近似手机端的「创建顺序」,让尾差落在同一笔上。
      const sorted = [...chosen].sort((a, b) => a.tx_index - b.tx_index)
      const bases = sorted.map(baseAmount)
      const baseTotal = bases.reduce((sum, v) => sum + v, 0)
      const overReceived = total - baseTotal

      let shares: number[]
      if (overReceived > EPS) {
        // 超报:每笔全额结清,差额另记收入(与手机端一致)。
        shares = bases
      } else {
        try {
          shares = allocateByAmount(bases, total)
        } catch (err) {
          notifyError(err)
          return
        }
      }

      setSubmitting(true)
      let claimSyncId = ''
      try {
        const claimMeta = await retryOnConflict(activeLedgerId, (base) =>
          createReimbursementClaim(token, activeLedgerId, base, {
            received_at: values.receivedAt,
            total_received: round2(total),
            currency_code: currency,
            amount: round2(total),
            account_id: values.accountId || null,
            note: values.note.trim() || null,
          }),
        )
        claimSyncId = claimMeta.entity_id || ''
        if (!claimSyncId) throw new Error('server did not return claim sync id')

        // 到账流水:一条或(超报时)两条。exclude_from_stats 与手机端一致,
        // 只有"超报差额"计入收支统计。happened_at 用当天 00:00 本地时区。
        const incomeNote =
          values.note.trim() ||
          t('reimbursements.register.autoNote').replace('{count}', String(sorted.length))
        const incomes: Array<{
          amount: number
          nativeAmount: number
          note: string
          countInStats: boolean
        }> = []
        if (overReceived > EPS) {
          const matchedNative = baseTotal
          const matchedAmount = round2((total * matchedNative) / total)
          const extraAmount = round2(total - matchedAmount)
          incomes.push({
            amount: matchedAmount,
            nativeAmount: matchedNative,
            note: incomeNote,
            countInStats: false,
          })
          incomes.push({
            amount: extraAmount,
            nativeAmount: round2(overReceived),
            note: `${incomeNote} (+${round2(overReceived)})`,
            countInStats: true,
          })
        } else {
          incomes.push({
            amount: round2(total),
            nativeAmount: round2(total),
            note: incomeNote,
            countInStats: false,
          })
        }

        const happenedAt = `${values.receivedAt}T00:00:00`
        for (const inc of incomes) {
          await retryOnConflict(activeLedgerId, (base) =>
            createTransaction(token, activeLedgerId, base, {
              tx_type: 'income',
              amount: inc.amount,
              native_amount: inc.nativeAmount,
              currency_code: currency,
              happened_at: happenedAt,
              note: inc.note,
              account_id: values.accountId || null,
              exclude_from_stats: !inc.countInStats,
              exclude_from_budget: !inc.countInStats,
              reimbursement_status: 0,
              reimbursement_claim_sync_id: claimSyncId,
            }),
          )
        }

        for (let i = 0; i < sorted.length; i += 1) {
          const tx = sorted[i]
          await retryOnConflict(activeLedgerId, (base) =>
            updateTransaction(token, activeLedgerId, tx.id, base, {
              reimbursement_status: 2,
              reimbursed_amount: round2(shares[i]),
              reimbursement_claim_sync_id: claimSyncId,
            }),
          )
        }

        notifySuccess(t('reimbursements.register.success'))
        setRegisterOpen(false)
        setSelectedIds([])
        await refresh()
      } catch (err) {
        if (isWriteConflict(err)) await refresh()
        // 半成品提示:单据可能已建,但交易/流水没走完。
        if (claimSyncId) {
          toast.error(t('reimbursements.register.partial'), t('notice.error'))
        } else {
          notifyError(err)
        }
      } finally {
        setSubmitting(false)
      }
    },
    [
      activeLedgerId,
      pending,
      token,
      currency,
      t,
      toast,
      retryOnConflict,
      isWriteConflict,
      notifyError,
      notifySuccess,
      refresh,
    ],
  )

  const voidClaim = useCallback(
    async (claim: ReadReimbursementClaim) => {
      if (!activeLedgerId) return
      setSubmitting(true)
      try {
        // 与手机端 revokeReimbursementClaim 同顺序:先删到账流水(余额回滚),
        // 再把支出退回"报销中",最后把单据置 voided。顺序反了收入流水会
        // 被当成支出改成报销中。
        for (const inc of detailIncomes) {
          await retryOnConflict(activeLedgerId, (base) =>
            deleteTransaction(token, activeLedgerId, inc.id, base),
          )
        }
        for (const tx of detailExpenses) {
          await retryOnConflict(activeLedgerId, (base) =>
            updateTransaction(token, activeLedgerId, tx.id, base, {
              reimbursement_status: 1,
              reimbursed_amount: 0,
              // 显式 null = 清空单据归属(服务端会落成空串),不是"不变"。
              reimbursement_claim_sync_id: null,
            }),
          )
        }
        await retryOnConflict(activeLedgerId, (base) =>
          updateReimbursementClaim(token, activeLedgerId, claim.sync_id, base, {
            status: 'voided',
          }),
        )
        notifySuccess(t('reimbursements.detail.voided'))
        setDetailClaim(null)
        await refresh()
      } catch (err) {
        if (isWriteConflict(err)) await refresh()
        notifyError(err)
      } finally {
        setSubmitting(false)
      }
    },
    [
      activeLedgerId,
      detailIncomes,
      detailExpenses,
      token,
      t,
      retryOnConflict,
      isWriteConflict,
      notifyError,
      notifySuccess,
      refresh,
    ],
  )

  return (
    <div className="space-y-4">
      {!activeLedgerId ? (
        <p className="text-sm text-muted-foreground">{t('shell.selectLedgerFirst')}</p>
      ) : (
        <>
          <PendingExpensesCard
            expenses={pending}
            members={members}
            currency={currency}
            selectedIds={new Set(selectedIds)}
            onToggle={togglePending}
            onToggleAll={toggleAllPending}
            onRegister={() => setRegisterOpen(true)}
            hasMore={pendingTotal > pending.length}
            onLoadMore={() => void refresh()}
            loading={submitting}
          />
          <ClaimsCard
            claims={claims}
            members={members}
            accounts={accounts}
            currency={currency}
            onOpen={(claim) => void openDetail(claim)}
          />
        </>
      )}

      <ReimbursementRegisterDialog
        open={registerOpen}
        expenses={pending}
        accounts={accounts}
        members={members}
        currency={currency}
        initialSelectedIds={selectedIds}
        submitting={submitting}
        onCancel={() => setRegisterOpen(false)}
        onSubmit={(values) => void submitRegister(values)}
      />

      <ReimbursementClaimDetailDialog
        open={!!detailClaim}
        claim={detailClaim}
        expenses={detailExpenses}
        incomes={detailIncomes}
        accounts={accounts}
        members={members}
        currency={currency}
        loading={detailLoading}
        submitting={submitting}
        onCancel={() => setDetailClaim(null)}
        onVoid={(claim) => void voidClaim(claim)}
      />
    </div>
  )
}
