import { authedGet } from './http'
import type { WorkspaceMember } from './types'

/**
 * 承担成员名单(M1)。user-global:不按账本过滤,一次拿整套。
 *
 * 服务端 `/workspace/members` 只返回名字非空的成员,并按 sortOrder 升序,
 * 前端不需要再排序。停用的成员(`isActive=false`)也会返回 —— 它们仍被
 * 历史交易引用,管理页要能看到并允许重新启用。
 */
export async function fetchWorkspaceMembers(token: string): Promise<WorkspaceMember[]> {
  const rows = await authedGet<WorkspaceMember[]>('/read/workspace/members', token)
  return Array.isArray(rows) ? rows : []
}
