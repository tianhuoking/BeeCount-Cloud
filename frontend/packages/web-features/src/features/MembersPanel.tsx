import { useMemo, useState } from 'react'

import type { WorkspaceMember } from '@beecount/api-client'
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

import { ListTableShell } from '../components/ListTableShell'

/**
 * 承担成员名单管理(M5-4)—— 对齐手机端 lib/pages/members/member_manage_page.dart。
 *
 * 成员是 **user-global** 名单(所有账本共用一份),停用只影响选择器,
 * 不动历史交易归属。web 端**不做排序**:按服务端 sortOrder 升序展示,
 * 顺序回手机端拖拽调整。
 */

/** 手机端 kMemberPalette 的同款 8 色(ARGB int,不是 CSS 色串)。 */
export const MEMBER_PALETTE: readonly number[] = [
  0xff7fd1c1,
  0xfff2a65a,
  0xff8aa8f2,
  0xffe48aa8,
  0xffb08be0,
  0xffe5c453,
  0xff7fb77e,
  0xff9aa0a6,
]

/** 名字长度上限,与手机端 member_edit_sheet.dart 的 maxLength: 12 一致。 */
export const MEMBER_NAME_MAX = 12

export type MemberForm = {
  /** null = 新增。 */
  editingId: string | null
  name: string
  color: number
}

/** 新增时默认挑一个还没被占用的色板色。 */
export function memberDefaults(members: WorkspaceMember[] = []): MemberForm {
  const used = new Set(members.map((m) => m.color))
  const color = MEMBER_PALETTE.find((c) => !used.has(c)) ?? MEMBER_PALETTE[0]
  return { editingId: null, name: '', color }
}

/** ARGB int → CSS 颜色。服务端 color 可能为 null(早期预设成员)。 */
export function argbToCss(argb: number): string {
  const a = ((argb >>> 24) & 0xff) / 255
  const r = (argb >>> 16) & 0xff
  const g = (argb >>> 8) & 0xff
  const b = argb & 0xff
  if (a >= 1) return `rgb(${r}, ${g}, ${b})`
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`
}

/**
 * 成员色点。
 *
 * 手机端 memberDotColor 按**本地自增 id** 稳定派生未设色的成员;web 端拿不到
 * 该 id,改用列表位置(同 sortOrder 升序)近似 —— 同一成员在同一次渲染序列里
 * 仍是同色,但手机与 web 可能落到不同色,这一点是有意接受的差异。
 */
export function memberDotColor(member: WorkspaceMember, index: number): string {
  const argb = member.color ?? MEMBER_PALETTE[index % MEMBER_PALETTE.length]
  return argbToCss(argb)
}

type MembersPanelProps = {
  rows: WorkspaceMember[]
  /** 写接口仅账本 owner;非 owner 只读展示。 */
  canManage: boolean
  busy: boolean
  onSave: (values: { editingId: string | null; name: string; color: number }) => Promise<boolean>
  onToggleActive: (row: WorkspaceMember) => void
  /** 删除前的占用检查由 Page 做(要现查交易笔数)。 */
  onDelete: (row: WorkspaceMember) => void
}

export function MembersPanel({
  rows,
  canManage,
  busy,
  onSave,
  onToggleActive,
  onDelete,
}: MembersPanelProps) {
  const t = useT()
  const [form, setForm] = useState<MemberForm>(() => memberDefaults(rows))
  const [dialogOpen, setDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [touched, setTouched] = useState(false)

  const trimmedName = form.name.trim()
  // 重名在本地先拦(名单是几百字节的全量数据,不必每次击键查服务端),
  // 服务端 snapshot_mutator 也有同一层兜底。
  const duplicate = useMemo(() => {
    const lower = trimmedName.toLowerCase()
    if (!lower) return false
    return rows.some(
      (m) => m.syncId !== form.editingId && m.name.trim().toLowerCase() === lower,
    )
  }, [rows, form.editingId, trimmedName])

  const tooLong = trimmedName.length > MEMBER_NAME_MAX
  const nameError = duplicate
    ? t('members.error.duplicate')
    : tooLong
      ? t('members.error.tooLong').replace('{max}', String(MEMBER_NAME_MAX))
      : ''
  const canSubmit = trimmedName.length > 0 && !nameError && !saving && !busy

  const openCreate = () => {
    setForm(memberDefaults(rows))
    setTouched(false)
    setDialogOpen(true)
  }

  const openEdit = (row: WorkspaceMember) => {
    const index = Math.max(
      0,
      rows.findIndex((r) => r.syncId === row.syncId),
    )
    setForm({
      editingId: row.syncId,
      name: row.name,
      // 未设色的老成员进编辑时先落到它当前展示的那个色,避免保存后突然变色。
      color: row.color ?? MEMBER_PALETTE[index % MEMBER_PALETTE.length],
    })
    setTouched(false)
    setDialogOpen(true)
  }

  const submit = async () => {
    setTouched(true)
    if (!canSubmit) return
    setSaving(true)
    try {
      const ok = await onSave({ editingId: form.editingId, name: trimmedName, color: form.color })
      if (ok) setDialogOpen(false)
    } finally {
      setSaving(false)
    }
  }

  const editingSelf = form.editingId
    ? rows.find((m) => m.syncId === form.editingId)?.isSelf === true
    : false

  return (
    <>
      <ListTableShell
        title={t('members.title')}
        actions={
          <>
            <span className="text-[11px] text-muted-foreground">
              {t('members.summary')
                .replace('{total}', String(rows.length))
                .replace('{active}', String(rows.filter((m) => m.isActive).length))}
            </span>
            <Button size="sm" disabled={!canManage || busy} onClick={openCreate}>
              {t('members.add')}
            </Button>
          </>
        }
      >
        <table className="w-full text-left text-[12px]">
          <thead className="bg-muted/40 text-[11px] text-muted-foreground">
            <tr>
              <th className="px-3 py-2">{t('members.column.name')}</th>
              <th className="px-2 py-2">{t('members.column.status')}</th>
              <th className="px-2 py-2 text-right">{t('members.column.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={3} className="px-3 py-8 text-center text-muted-foreground">
                  {t('members.empty')}
                </td>
              </tr>
            ) : (
              rows.map((row, index) => (
                <tr
                  key={row.syncId}
                  className={`border-t border-border/50 ${row.isActive ? '' : 'text-muted-foreground'}`}
                >
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full border border-border/40"
                        style={{
                          backgroundColor: memberDotColor(row, index),
                          opacity: row.isActive ? 1 : 0.35,
                        }}
                      />
                      <span
                        className={`truncate ${row.isActive ? 'font-medium' : ''}`}
                        title={row.name}
                      >
                        {row.name}
                      </span>
                      {row.isSelf ? (
                        <MemberTag label={t('reimbursements.memberSelf')} tone="primary" />
                      ) : null}
                      {row.isActive ? null : (
                        <MemberTag label={t('members.inactiveTag')} tone="muted" />
                      )}
                      {isPublicMemberName(row.name) ? (
                        <MemberTag label={t('members.publicTag')} tone="muted" />
                      ) : null}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                    {row.isSelf
                      ? t('members.selfHint')
                      : row.isActive
                        ? t('members.status.active')
                        : t('members.status.inactive')}
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canManage || busy}
                        onClick={() => openEdit(row)}
                      >
                        {t('common.edit')}
                      </Button>
                      {/* 本人不可停用、不可删除 —— 服务端也会拒绝,这里先不给按钮。 */}
                      {row.isSelf ? null : (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!canManage || busy}
                            onClick={() => onToggleActive(row)}
                          >
                            {row.isActive ? t('members.deactivate') : t('members.activate')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!canManage || busy}
                            onClick={() => onDelete(row)}
                          >
                            {t('common.delete')}
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
          {t('members.hint')}
        </p>
      </ListTableShell>

      <Dialog open={dialogOpen} onOpenChange={(next) => !next && !saving && setDialogOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {form.editingId ? t('members.editTitle') : t('members.addTitle')}
            </DialogTitle>
            <DialogDescription>{t('members.dialogDesc')}</DialogDescription>
          </DialogHeader>

          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor="member-name">{t('members.column.name')}</Label>
              <Input
                id="member-name"
                autoFocus
                maxLength={MEMBER_NAME_MAX}
                value={form.name}
                placeholder={t('members.namePlaceholder')}
                onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
              />
              {touched && nameError ? (
                <p className="text-[11px] text-destructive">{nameError}</p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {t('members.nameHint').replace('{max}', String(MEMBER_NAME_MAX))}
                </p>
              )}
            </div>

            <div className="grid gap-1.5">
              <Label>{t('members.color')}</Label>
              <div className="flex flex-wrap gap-2">
                {MEMBER_PALETTE.map((color) => {
                  const active = form.color === color
                  return (
                    <button
                      key={color}
                      type="button"
                      aria-label={`color ${color}`}
                      aria-pressed={active}
                      onClick={() => setForm((prev) => ({ ...prev, color }))}
                      className={`h-7 w-7 rounded-full border-2 transition-transform ${
                        active
                          ? 'scale-110 border-foreground'
                          : 'border-transparent hover:scale-105'
                      }`}
                      style={{ backgroundColor: argbToCss(color) }}
                    />
                  )
                })}
              </div>
            </div>

            {/* 服务端明确不接受 isSelf 变更,这里说明「本人」只在手机端指定。 */}
            {editingSelf ? (
              <p className="rounded-lg bg-muted/40 px-2 py-1.5 text-[11px] text-muted-foreground">
                {t('members.selfEditHint')}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setDialogOpen(false)}>
              {t('confirm.cancel')}
            </Button>
            <Button disabled={!canSubmit} onClick={() => void submit()}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function MemberTag({ label, tone }: { label: string; tone: 'primary' | 'muted' }) {
  return (
    <span
      className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-semibold leading-none ${
        tone === 'primary'
          ? 'bg-primary/15 text-primary'
          : 'bg-muted text-muted-foreground'
      }`}
    >
      {label}
    </span>
  )
}

/** 「家庭公共」没有专门字段,按约定名识别 —— 同手机端 isPublicMember。 */
export function isPublicMemberName(name: string): boolean {
  return name === '家庭公共'
}
