"""MCP 分析工具的支出报销口径(M5)。

``analysis_tools.analyze_transactions`` 在 Python 侧自己累加金额,不复用
read 路由的 SQL,所以口径要单独接一次。这里锁的是折算规则本身。

集成链路(analyze_transactions → 累加)没有配套用例:既有 MCP 测试都建在
fastapi TestClient 上,而本机 Windows 起 TestClient 会卡在 asyncio 的
socketpair(socket.accept 阻塞),整个 tests/test_mcp_*.py 都无法在本机执行。
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.mcp.analysis_tools import _reimbursement_net_expense


def row(status, reimbursed):
    return SimpleNamespace(reimbursement_status=status, reimbursed_amount=reimbursed)


def test_not_reimbursable_counts_full_amount():
    assert _reimbursement_net_expense(row(0, 0), 125.6) == 125.6


def test_pending_counts_zero():
    """报销中 = 垫付未收回,不占当期支出(与手机端口径一致)。"""
    assert _reimbursement_net_expense(row(1, 0), 125.6) == 0.0
    # 报销中理论上实收为 0;即使脏数据带了实收,也按 0 计。
    assert _reimbursement_net_expense(row(1, 50), 125.6) == 0.0


def test_done_counts_original_minus_received():
    # 浮点减法有尾差(125.6 - 90 = 35.599999999999994),与手机端 double 一致,
    # 展示层统一 round2,这里按近似比较。
    assert _reimbursement_net_expense(row(2, 90), 125.6) == pytest.approx(35.6)


def test_done_over_received_clamps_to_zero():
    """超报(实收 > 原额)时截断到 0,不能出现负支出。"""
    assert _reimbursement_net_expense(row(2, 200), 125.6) == 0.0


def test_done_with_missing_received_amount_counts_full():
    assert _reimbursement_net_expense(row(2, None), 80.0) == 80.0


def test_unknown_status_falls_back_to_full_amount():
    """旧数据没有这列(None)时按"不涉报销"处理,不能凭空清零。"""
    assert _reimbursement_net_expense(row(None, None), 60.0) == 60.0
