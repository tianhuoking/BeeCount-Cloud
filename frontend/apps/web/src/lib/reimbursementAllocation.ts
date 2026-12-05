/**
 * 报销分摊 —— 严格对齐手机端 lib/utils/reimbursement_allocation.dart。
 *
 * 两端必须算出完全相同的每笔实收金额,否则同一笔登记在手机上改一次、
 * 在 web 上再改一次会让 reimbursed_amount 来回跳。
 *
 * 规则(与 Dart 版逐行对应):
 *   1. 原额与总额都先转成"分"(Math.round),避免浮点误差;
 *   2. 按原额占比分整数分(向下取整),再把余下的分按"余数从大到小、
 *      同余数按下标升序"逐笔补 1 分;
 *   3. 补分时跳过已达自身原额的笔,保证实收不超过原额。
 */
export function allocateByAmount(bases: number[], total: number): number[] {
  if (bases.length === 0) throw new Error('至少需要一笔原额')
  if (bases.some((b) => b < 0)) throw new Error('原额不能为负数')

  const cents = bases.map((b) => Math.round(b * 100))
  const baseTotal = cents.reduce((sum, c) => sum + c, 0)
  if (baseTotal <= 0) throw new Error('原额合计必须大于 0')

  const totalCents = Math.round(total * 100)
  if (totalCents <= 0) throw new Error('到账额必须大于 0')
  if (totalCents > baseTotal) throw new Error('到账额不能超过原额合计')

  const shares = cents.map((c) => Math.floor((totalCents * c) / baseTotal))
  const remainders = cents.map((c) => (totalCents * c) % baseTotal)

  let left = totalCents - shares.reduce((sum, s) => sum + s, 0)
  if (left > 0) {
    const order = cents.map((_, i) => i).sort((a, b) => {
      const byRemainder = remainders[b] - remainders[a]
      return byRemainder !== 0 ? byRemainder : a - b
    })
    for (const i of order) {
      if (left === 0) break
      if (shares[i] >= cents[i]) continue
      shares[i] += 1
      left -= 1
    }
  }

  return shares.map((s) => s / 100)
}
