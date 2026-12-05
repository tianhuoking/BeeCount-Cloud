import { useCallback, useEffect, useState } from 'react'

import {
  ApiError,
  createMember,
  deleteMember,
  fetchWorkspaceMembers,
  fetchWorkspaceTransactions,
  updateMember,
  type WorkspaceMember,
} from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import { ConfirmDialog, MembersPanel } from '@beecount/web-features'

import { useLedgerWrite } from '../../app/useLedgerWrite'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { localizeError } from '../../i18n/errors'

/**
 * 承担成员名单管理(M5-4)—— 对齐手机端 member_manage_page.dart。
 *
 * 成员是 user-global 名单,但写接口挂在账本下且**仅 owner** 可用
 * (`src/routers/write/members.py` 的 `_OWNER_ONLY_ROLES`),所以写操作
 * 必须带 activeLedgerId;非 owner 进页面时只读,按钮禁用。
 *
 * 删除的前置检查在这边做:服务端 `snapshot_mutator.delete_member` 只拦
 * 「本人」,不拦被交易引用的成员,直接删会让历史交易的 member_sync_id
 * 指向不存在的成员。手机端靠 countTransactionsForMember 拦,web 端用
 * 现有交易列表接口的 total 回答同一个问题。
 */
export function MembersPage() {
  const t = useT()
  const toast = useToast()
  const { token } = useAuth()
  const { activeLedgerId } = useLedgers()
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()

  const [rows, setRows] = usePageCache<WorkspaceMember[]>('members:rows', [])
  const [busy, setBusy] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<WorkspaceMember | null>(null)

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t],
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t],
  )

  const refresh = useCallback(async () => {
    try {
      setRows(await fetchWorkspaceMembers(token))
    } catch (err) {
      notifyError(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, notifyError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useSyncRefresh(() => {
    void refresh()
  })

  const save = useCallback(
    async (values: { editingId: string | null; name: string; color: number }): Promise<boolean> => {
      if (!activeLedgerId) {
        toast.error(t('shell.selectLedgerFirst'), t('notice.error'))
        return false
      }
      setBusy(true)
      try {
        if (values.editingId) {
          await retryOnConflict(activeLedgerId, (base) =>
            updateMember(token, activeLedgerId, values.editingId!, base, {
              name: values.name,
              color: values.color,
            }),
          )
        } else {
          await retryOnConflict(activeLedgerId, (base) =>
            createMember(token, activeLedgerId, base, {
              name: values.name,
              color: values.color,
            }),
          )
        }
        await refresh()
        notifySuccess(
          values.editingId ? t('notice.memberUpdated') : t('notice.memberCreated'),
        )
        return true
      } catch (err) {
        if (isWriteConflict(err)) await refresh()
        // 服务端重名兜底(snapshot_mutator 抛 "duplicated member"):翻成人话。
        if (err instanceof ApiError && /duplicated member/i.test(err.message || '')) {
          toast.error(t('members.error.duplicate'), t('notice.error'))
        } else {
          notifyError(err)
        }
        return false
      } finally {
        setBusy(false)
      }
    },
    [
      activeLedgerId,
      token,
      t,
      toast,
      retryOnConflict,
      isWriteConflict,
      notifyError,
      notifySuccess,
      refresh,
    ],
  )

  const toggleActive = useCallback(
    async (row: WorkspaceMember) => {
      if (!activeLedgerId) return
      setBusy(true)
      try {
        await retryOnConflict(activeLedgerId, (base) =>
          updateMember(token, activeLedgerId, row.syncId, base, {
            isActive: !row.isActive,
          }),
        )
        await refresh()
        notifySuccess(row.isActive ? t('notice.memberDeactivated') : t('notice.memberActivated'))
      } catch (err) {
        if (isWriteConflict(err)) await refresh()
        if (err instanceof ApiError && /self member cannot be deactivated/i.test(err.message || '')) {
          toast.error(t('members.error.selfProtected'), t('notice.error'))
        } else {
          notifyError(err)
        }
      } finally {
        setBusy(false)
      }
    },
    [
      activeLedgerId,
      token,
      t,
      toast,
      retryOnConflict,
      isWriteConflict,
      notifyError,
      notifySuccess,
      refresh,
    ],
  )

  /** 删除前先问服务端「这个成员名下还有几笔交易」。 */
  const requestDelete = useCallback(
    async (row: WorkspaceMember) => {
      if (!activeLedgerId) return
      setBusy(true)
      try {
        const page = await fetchWorkspaceTransactions(token, {
          memberSyncId: row.syncId,
          limit: 1,
        })
        if (page.total > 0) {
          toast.error(
            t('members.error.inUse')
              .replace('{name}', row.name)
              .replace('{count}', String(page.total)),
            t('notice.error'),
          )
          return
        }
        setPendingDelete(row)
      } catch (err) {
        notifyError(err)
      } finally {
        setBusy(false)
      }
    },
    [activeLedgerId, token, t, toast, notifyError],
  )

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || !activeLedgerId) return
    const row = pendingDelete
    setBusy(true)
    try {
      await retryOnConflict(activeLedgerId, (base) =>
        deleteMember(token, activeLedgerId, row.syncId, base),
      )
      await refresh()
      notifySuccess(t('notice.memberDeleted'))
    } catch (err) {
      if (isWriteConflict(err)) await refresh()
      notifyError(err)
    } finally {
      setBusy(false)
      setPendingDelete(null)
    }
  }, [
    pendingDelete,
    activeLedgerId,
    token,
    t,
    retryOnConflict,
    isWriteConflict,
    notifyError,
    notifySuccess,
    refresh,
  ])

  return (
    <>
      {!activeLedgerId ? (
        <p className="text-sm text-muted-foreground">{t('shell.selectLedgerFirst')}</p>
      ) : null}
      <MembersPanel
        rows={rows}
        canManage={!!activeLedgerId}
        busy={busy}
        onSave={save}
        onToggleActive={(row) => void toggleActive(row)}
        onDelete={(row) => void requestDelete(row)}
      />
      <ConfirmDialog
        open={!!pendingDelete}
        title={t('members.deleteTitle')}
        description={
          pendingDelete
            ? t('members.deleteDesc').replace('{name}', pendingDelete.name)
            : ''
        }
        confirmText={t('common.delete')}
        cancelText={t('confirm.cancel')}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </>
  )
}
