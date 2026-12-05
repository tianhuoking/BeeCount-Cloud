import { describe, expect, it } from 'vitest'

import { allocateByAmount } from './lib/reimbursementAllocation'

/**
 * 与手机端 test/utils/reimbursement_allocation_test.dart 逐条对齐 ——
 * 两边同一个输入必须给出同一个输出,否则同一笔登记在两端改来改去会让
 * 每笔实收金额抖动。
 */
describe('allocateByAmount 正常分摊', () => {
  it('单笔等价于全额', () => {
    expect(allocateByAmount([320], 320)).toEqual([320])
  })

  it('能整除时按比例均分', () => {
    expect(allocateByAmount([100, 100, 100], 150)).toEqual([50, 50, 50])
  })

  it('除不尽时尾差按余数补齐，合计精确', () => {
    const result = allocateByAmount([100, 100, 100], 100)
    expect(result.reduce((a, b) => a + b)).toBeCloseTo(100, 9)
    expect(result[0]).toBeCloseTo(33.34, 9)
    expect(result[1]).toBeCloseTo(33.33, 9)
    expect(result[2]).toBeCloseTo(33.33, 9)
  })

  it('任何一笔都不超出自身原额（0.99 分三笔的经典坑）', () => {
    const bases = [0.34, 0.33, 0.33]
    const result = allocateByAmount(bases, 0.99)
    for (let i = 0; i < bases.length; i += 1) {
      expect(result[i]).toBeLessThanOrEqual(bases[i] + 1e-9)
    }
    expect(result.reduce((a, b) => a + b)).toBeCloseTo(0.99, 9)
  })

  it('真实两笔按原额比例分摊', () => {
    const result = allocateByAmount([320, 460], 700)
    expect(result[0]).toBeCloseTo(287.18, 9)
    expect(result[1]).toBeCloseTo(412.82, 9)
    expect(result.reduce((a, b) => a + b)).toBeCloseTo(700, 9)
  })

  it('到账额等于原额合计时逐笔全额', () => {
    expect(allocateByAmount([320, 460, 68.5], 848.5)).toEqual([320, 460, 68.5])
  })

  it('原额为 0 的笔分到 0', () => {
    expect(allocateByAmount([0, 100], 100)).toEqual([0, 100])
  })

  it('总到账 0.01 只落在一笔上', () => {
    const result = allocateByAmount([10, 10, 10], 0.01)
    expect(result.reduce((a, b) => a + b)).toBeCloseTo(0.01, 9)
    expect(result.filter((v) => v > 0).length).toBe(1)
  })
})

describe('allocateByAmount 非法输入', () => {
  it('到账额超过原额合计', () => {
    expect(() => allocateByAmount([100, 100], 250)).toThrow()
  })

  it('到账额不大于 0', () => {
    expect(() => allocateByAmount([100], 0)).toThrow()
    expect(() => allocateByAmount([100], -5)).toThrow()
  })

  it('原额列表为空', () => {
    expect(() => allocateByAmount([], 10)).toThrow()
  })

  it('含负数原额', () => {
    expect(() => allocateByAmount([-1, 100], 50)).toThrow()
  })

  it('原额合计为 0', () => {
    expect(() => allocateByAmount([0, 0], 1)).toThrow()
  })
})
