import { useEffect, useMemo, useState } from 'react'

import type {
  ReadReimbursementClaim,
  WorkspaceAccount,
  WorkspaceMember,
  WorkspaceTransaction,
} from '@beecount/api-client'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  useT,
} from '@beecount/ui'

import { Amount } from '../components/Amount'
import { ListTableShell } from '../components/ListTableShell'

/**
 * 报销管理(M5)—— 对齐手机端 lib/pages/reimbursement/pending/pending_reimbursements_page.dart。
 *
 * 手机端两个分段:
 *   - 待报销: reimbursement_status = 1 的支出,勾选后「登记到账」
 *   - 已到账: 报销单(claim)列表,点进看覆盖了哪些支出与到账流水
 *
 * web 端保持同一信息架构,只是把「已到账」做成可撤销 + 可看明细。
 */

// ── 列表:待报销支出 ───────────────────────────────────────────

type PendingExpensesCardProps = {
  expenses: WorkspaceTransaction[]
  members: WorkspaceMember[]
  currency: string
  selectedIds: Set<string>
  onToggle: (txId: string) => void
  onToggleAll: () => void
  onRegister: () => void
  /** 还有更多未加载(服务端 total > items.length)。 */
  hasMore: boolean
  onLoadMore: () => void
  loading: boolean
}

export function PendingExpensesCard({
  expenses,
  members,
  currency,
  selectedIds,
  onToggle,
  onToggleAll,
  onRegister,
  hasMore,
  onLoadMore,
  loading,
}: PendingExpensesCardProps) {
  const t = useT()
  const memberNameById = useMemberNameMap(members)
  const selected = expenses.filter((tx) => selectedIds.has(tx.id))
  const selectedTotal = selected.reduce((sum, tx) => sum + baseAmount(tx), 0)
  const allSelected = expenses.length > 0 && selected.length === expenses.length

  return (
    <ListTableShell
      title={t('reimbursements.pending.title')}
      actions={
        <>
          <span className="text-[11px] text-muted-foreground">
            {t('reimbursements.pending.summary')
              .replace('{count}', String(expenses.length))
              .replace('{amount}', formatMoney(selectedTotal, currency))}
          </span>
          <Button size="sm" disabled={selected.length === 0 || loading} onClick={onRegister}>
            {t('reimbursements.pending.register')}
          </Button>
        </>
      }
    >
      <table className="w-full text-left text-[12px]">
        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
          <tr>
            <th className="w-8 px-2 py-2">
              <input
                type="checkbox"
                aria-label={t('reimbursements.pending.selectAll')}
                checked={allSelected}
                onChange={onToggleAll}
              />
            </th>
            <th className="px-2 py-2">{t('common.date')}</th>
            <th className="px-2 py-2">{t('reimbursements.column.note')}</th>
            <th className="px-2 py-2">{t('reimbursements.column.member')}</th>
            <th className="px-2 py-2 text-right">{t('reimbursements.column.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {expenses.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                {t('reimbursements.pending.empty')}
              </td>
            </tr>
          ) : (
            expenses.map((tx) => {
              const checked = selectedIds.has(tx.id)
              return (
                <tr
                  key={tx.id}
                  className={`border-t border-border/50 ${checked ? 'bg-primary/5' : ''}`}
                >
                  <td className="px-2 py-2">
                    <input
                      type="checkbox"
                      aria-label={tx.note || tx.id}
                      checked={checked}
                      onChange={() => onToggle(tx.id)}
                    />
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                    {formatDay(tx.happened_at)}
                  </td>
                  <td className="max-w-[280px] truncate px-2 py-2">
                    {tx.note || tx.category_name || t('reimbursements.untitled')}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                    {tx.member_sync_id
                      ? memberNameById[tx.member_sync_id] || t('reimbursements.memberUnknown')
                      : t('reimbursements.memberSelf')}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <Amount value={baseAmount(tx)} currency={currency} showCurrency />
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
      {hasMore ? (
        <div className="border-t border-border/60 p-2 text-center">
          <Button variant="outline" size="sm" disabled={loading} onClick={onLoadMore}>
            {t('reimbursements.loadMore')}
          </Button>
        </div>
      ) : null}
    </ListTableShell>
  )
}

// ── 列表:报销单(已到账) ───────────────────────────────────

type ClaimsCardProps = {
  claims: ReadReimbursementClaim[]
  members: WorkspaceMember[]
  accounts: WorkspaceAccount[]
  currency: string
  onOpen: (claim: ReadReimbursementClaim) => void
}

export function ClaimsCard({ claims, members, accounts, currency, onOpen }: ClaimsCardProps) {
  const t = useT()
  const accountNameById = useMemo(() => {
    const out: Record<string, string> = {}
    for (const acc of accounts) out[acc.id] = acc.name
    return out
  }, [accounts])
  const memberNameById = useMemberNameMap(members)

  return (
    <ListTableShell title={t('reimbursements.claims.title')}>
      <table className="w-full text-left text-[12px]">
        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
          <tr>
            <th className="px-2 py-2">{t('reimbursements.column.receivedAt')}</th>
            <th className="px-2 py-2">{t('reimbursements.column.note')}</th>
            <th className="px-2 py-2">{t('reimbursements.column.account')}</th>
            <th className="px-2 py-2 text-right">{t('reimbursements.column.amount')}</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {claims.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                {t('reimbursements.claims.empty')}
              </td>
            </tr>
          ) : (
            claims.map((claim) => (
              <tr key={claim.sync_id} className="border-t border-border/50 hover:bg-muted/30">
                <td className="whitespace-nowrap px-2 py-2">{formatDay(claim.received_at)}</td>
                <td className="max-w-[260px] truncate px-2 py-2">
                  {claim.note || t('reimbursements.untitled')}
                </td>
                <td className="max-w-[180px] truncate px-2 py-2 text-muted-foreground">
                  {claim.account_sync_id
                    ? accountNameById[claim.account_sync_id] || t('reimbursements.accountDeleted')
                    : t('reimbursements.accountNone')}
                </td>
                <td className="px-2 py-2 text-right">
                  <Amount value={claim.total_received} currency={currency} showCurrency />
                </td>
                <td className="px-2 py-2 text-right">
                  <Button variant="outline" size="sm" onClick={() => onOpen(claim)}>
                    {t('reimbursements.claims.detail')}
                  </Button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
        {t('reimbursements.claims.hint').replace(
          '{members}',
          String(
            members.filter((m) => m.isActive).length,
          ),
        )}
      </p>
    </ListTableShell>
  )
}

// ── 对话框:登记到账 ────────────────────────────────────────

export type ClaimFormValues = {
  receivedAt: string
  totalReceived: string
  accountId: string
  note: string
  transactionIds: string[]
}

type RegisterDialogProps = {
  open: boolean
  expenses: WorkspaceTransaction[]
  accounts: WorkspaceAccount[]
  members: WorkspaceMember[]
  currency: string
  initialSelectedIds: string[]
  submitting: boolean
  onCancel: () => void
  onSubmit: (values: ClaimFormValues) => void
}

export function ReimbursementRegisterDialog({
  open,
  expenses,
  accounts,
  members,
  currency,
  initialSelectedIds,
  submitting,
  onCancel,
  onSubmit,
}: RegisterDialogProps) {
  const t = useT()
  const memberNameById = useMemberNameMap(members)
  const [receivedAt, setReceivedAt] = useState(() => todayIso())
  const [totalReceived, setTotalReceived] = useState('')
  const [accountId, setAccountId] = useState('')
  const [note, setNote] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [error, setError] = useState('')

  // 打开时用父级传来的勾选重置;关闭不清,避免撤回到一半丢失输入。
  useEffect(() => {
    if (!open) return
    setSelectedIds(initialSelectedIds)
    const sum = expenses
      .filter((tx) => initialSelectedIds.includes(tx.id))
      .reduce((acc, tx) => acc + baseAmount(tx), 0)
    setTotalReceived(sum > 0 ? sum.toFixed(2) : '')
    setError('')
    // expenses 只用于初始金额,不跟随变化重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialSelectedIds])

  const selected = expenses.filter((tx) => selectedIds.includes(tx.id))
  const selectedBaseTotal = selected.reduce((sum, tx) => sum + baseAmount(tx), 0)

  const toggle = (txId: string) => {
    setSelectedIds((prev) =>
      prev.includes(txId) ? prev.filter((id) => id !== txId) : [...prev, txId],
    )
  }

  const handleSubmit = () => {
    const total = Number(totalReceived)
    if (!receivedAt) {
      setError(t('reimbursements.error.dateRequired'))
      return
    }
    if (!Number.isFinite(total) || total <= 0) {
      setError(t('reimbursements.error.amountInvalid'))
      return
    }
    if (selectedIds.length === 0) {
      setError(t('reimbursements.error.selectRequired'))
      return
    }
    setError('')
    onSubmit({ receivedAt, totalReceived: totalReceived, accountId, note, transactionIds: selectedIds })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('reimbursements.register.title')}</DialogTitle>
          <DialogDescription>{t('reimbursements.register.desc')}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="claim-received-at">{t('reimbursements.column.receivedAt')}</Label>
            <Input
              id="claim-received-at"
              type="date"
              value={receivedAt}
              onChange={(e) => setReceivedAt(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="claim-total">
              {t('reimbursements.register.total')} ({currency})
            </Label>
            <Input
              id="claim-total"
              inputMode="decimal"
              value={totalReceived}
              onChange={(e) => setTotalReceived(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="claim-account">{t('reimbursements.column.account')}</Label>
            <select
              id="claim-account"
              className="h-9 rounded-md border border-border/70 bg-background px-2 text-[12px]"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="">{t('reimbursements.accountNone')}</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="claim-note">{t('reimbursements.column.note')}</Label>
            <Input
              id="claim-note"
              value={note}
              placeholder={t('reimbursements.register.notePlaceholder')}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <div className="max-h-[42vh] overflow-auto rounded-xl border border-border/70">
          <table className="w-full text-left text-[12px]">
            <thead className="sticky top-0 bg-muted/80 text-[11px] text-muted-foreground backdrop-blur">
              <tr>
                <th className="w-8 px-2 py-2" />
                <th className="px-2 py-2">{t('common.date')}</th>
                <th className="px-2 py-2">{t('reimbursements.column.note')}</th>
                <th className="px-2 py-2">{t('reimbursements.column.member')}</th>
                <th className="px-2 py-2 text-right">{t('reimbursements.column.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((tx) => (
                <tr key={tx.id} className="border-t border-border/50">
                  <td className="px-2 py-2">
                    <input
                      type="checkbox"
                      aria-label={tx.note || tx.id}
                      checked={selectedIds.includes(tx.id)}
                      onChange={() => toggle(tx.id)}
                    />
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                    {formatDay(tx.happened_at)}
                  </td>
                  <td className="max-w-[240px] truncate px-2 py-2">
                    {tx.note || tx.category_name || t('reimbursements.untitled')}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                    {tx.member_sync_id
                      ? memberNameById[tx.member_sync_id] || t('reimbursements.memberUnknown')
                      : t('reimbursements.memberSelf')}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <Amount value={baseAmount(tx)} currency={currency} showCurrency />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>
            {t('reimbursements.register.selected')
              .replace('{count}', String(selectedIds.length))
              .replace('{amount}', formatMoney(selectedBaseTotal, currency))}
          </span>
          {Number(totalReceived) > selectedBaseTotal + 0.005 ? (
            <span className="text-expense">
              {t('reimbursements.register.overReceived').replace(
                '{amount}',
                formatMoney(Number(totalReceived) - selectedBaseTotal, currency),
              )}
            </span>
          ) : null}
        </div>

        {error ? <p className="text-[12px] text-destructive">{error}</p> : null}

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onCancel}>
            {t('confirm.cancel')}
          </Button>
          <Button disabled={submitting} onClick={handleSubmit}>
            {t('reimbursements.register.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── 对话框:单据详情 ────────────────────────────────────────

type ClaimDetailDialogProps = {
  open: boolean
  claim: ReadReimbursementClaim | null
  expenses: WorkspaceTransaction[]
  incomes: WorkspaceTransaction[]
  accounts: WorkspaceAccount[]
  members: WorkspaceMember[]
  currency: string
  loading: boolean
  submitting: boolean
  onCancel: () => void
  onVoid: (claim: ReadReimbursementClaim) => void
}

export function ReimbursementClaimDetailDialog({
  open,
  claim,
  expenses,
  incomes,
  accounts,
  members,
  currency,
  loading,
  submitting,
  onCancel,
  onVoid,
}: ClaimDetailDialogProps) {
  const t = useT()
  const memberNameById = useMemberNameMap(members)
  const accountNameById = useMemo(() => {
    const out: Record<string, string> = {}
    for (const acc of accounts) out[acc.id] = acc.name
    return out
  }, [accounts])

  const coveredTotal = expenses.reduce((sum, tx) => sum + baseAmount(tx), 0)
  const receivedTotal = expenses.reduce((sum, tx) => sum + (tx.reimbursed_amount || 0), 0)

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('reimbursements.detail.title')}</DialogTitle>
          <DialogDescription>
            {claim
              ? `${formatDay(claim.received_at)} · ${formatMoney(claim.total_received, currency)}`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {claim ? (
          <div className="grid gap-2 text-[12px] sm:grid-cols-2">
            <InfoRow label={t('reimbursements.column.account')}>
              {claim.account_sync_id
                ? accountNameById[claim.account_sync_id] || t('reimbursements.accountDeleted')
                : t('reimbursements.accountNone')}
            </InfoRow>
            <InfoRow label={t('reimbursements.detail.note')}>
              {claim.note || t('reimbursements.untitled')}
            </InfoRow>
            <InfoRow label={t('reimbursements.detail.coveredTotal')}>
              {formatMoney(coveredTotal, currency)}
            </InfoRow>
            <InfoRow label={t('reimbursements.detail.receivedTotal')}>
              {formatMoney(receivedTotal, currency)}
            </InfoRow>
          </div>
        ) : null}

        <div className="max-h-[38vh] overflow-auto rounded-xl border border-border/70">
          <table className="w-full text-left text-[12px]">
            <thead className="sticky top-0 bg-muted/80 text-[11px] text-muted-foreground backdrop-blur">
              <tr>
                <th className="px-2 py-2">{t('common.date')}</th>
                <th className="px-2 py-2">{t('reimbursements.column.note')}</th>
                <th className="px-2 py-2">{t('reimbursements.column.member')}</th>
                <th className="px-2 py-2 text-right">{t('reimbursements.detail.original')}</th>
                <th className="px-2 py-2 text-right">{t('reimbursements.detail.received')}</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                    {t('reimbursements.detail.loading')}
                  </td>
                </tr>
              ) : expenses.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                    {t('reimbursements.detail.noExpenses')}
                  </td>
                </tr>
              ) : (
                expenses.map((tx) => (
                  <tr key={tx.id} className="border-t border-border/50">
                    <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                      {formatDay(tx.happened_at)}
                    </td>
                    <td className="max-w-[240px] truncate px-2 py-2">
                      {tx.note || tx.category_name || t('reimbursements.untitled')}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                      {tx.member_sync_id
                        ? memberNameById[tx.member_sync_id] || t('reimbursements.memberUnknown')
                        : t('reimbursements.memberSelf')}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount value={baseAmount(tx)} currency={currency} showCurrency />
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount
                        value={tx.reimbursed_amount || 0}
                        currency={currency}
                        showCurrency
                        tone="positive"
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
          {incomes.length === 0
            ? t('reimbursements.detail.noIncome')
            : incomes.map((inc) => (
                <div key={inc.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{inc.note || t('reimbursements.detail.income')}</span>
                  <Amount value={baseAmount(inc)} currency={currency} showCurrency tone="positive" />
                </div>
              ))}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onCancel}>
            {t('confirm.cancel')}
          </Button>
          {claim && claim.status === 'active' ? (
            <Button
              variant="destructive"
              disabled={submitting}
              onClick={() => onVoid(claim)}
            >
              {t('reimbursements.detail.void')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── 内部小工具 ─────────────────────────────────────────────

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2 py-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate font-medium">{children}</span>
    </div>
  )
}

function useMemberNameMap(members: WorkspaceMember[]): Record<string, string> {
  return useMemo(() => {
    const out: Record<string, string> = {}
    for (const m of members) out[m.syncId] = m.name
    return out
  }, [members])
}

/** 报销口径的"原额":折本位币快照优先,与手机端 baseAmount 一致。 */
export function baseAmount(tx: WorkspaceTransaction): number {
  return Number(tx.native_amount ?? tx.amount) || 0
}

function formatDay(value: string): string {
  if (!value) return ''
  // 服务端给 ISO(带时区)或 yyyy-MM-dd;统一截到日期。
  return value.length >= 10 ? value.slice(0, 10) : value
}

function todayIso(): string {
  const now = new Date()
  const m = `${now.getMonth() + 1}`.padStart(2, '0')
  const d = `${now.getDate()}`.padStart(2, '0')
  return `${now.getFullYear()}-${m}-${d}`
}

function formatMoney(value: number, currency: string): string {
  const symbol =
    currency === 'CNY' || currency === 'JPY'
      ? '¥'
      : currency === 'USD'
        ? '$'
        : currency === 'EUR'
          ? '€'
          : ''
  return `${symbol}${value.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}
