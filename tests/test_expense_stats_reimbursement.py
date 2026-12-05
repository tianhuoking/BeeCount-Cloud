"""支出统计的报销口径(M5)。

手机端有 5 处聚合都按同一口径折算支出:
    CASE reimbursement_status
      WHEN 1 THEN 0
      WHEN 2 THEN MAX(0, COALESCE(native, amount) - COALESCE(reimbursed, 0))
      ELSE COALESCE(native, amount)
    END

对应到服务端:
    _projection_totals        → 账本卡片支出总额
    workspace_analytics       → 概览报表的 series / 分类排行
    list_workspace_tags       → 标签 expense_total
    list_budgets_usage        → 预算已用量(手机端 budget 用的是 exclude_from_budget)

这些用例锁的是"报销中不计、已报销只计自己那部分、超报截断到 0"三条,
以及余额口径不受影响(余额=钱的位置,必须含全部流水)。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src.database import Base
from src.models import (
    Ledger,
    LedgerMember,
    ReadBudgetProjection,
    User,
    UserTagProjection,
)
from src.projection import upsert_tx
from src.routers.read._shared import _projection_totals
from src.routers.read.ledgers import list_budgets_usage
from src.routers.read.workspace import list_workspace_tags, workspace_analytics


LEDGER_PK = "led-stats-pk"
LEDGER_EXT = "led-stats"


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    user = User(email="stats@example.com", password_hash="x", is_admin=False, is_enabled=True)
    db.add(user)
    db.flush()
    db.add(
        Ledger(
            id=LEDGER_PK,
            user_id=user.id,
            external_id=LEDGER_EXT,
            name="统计测试账本",
            currency="CNY",
        )
    )
    db.add(LedgerMember(ledger_id=LEDGER_PK, user_id=user.id, role="owner"))
    db.commit()
    return db, user


def add_tx(db, user, sync_id, tx_type, amount, *, status=0, reimbursed=0.0,
           exclude_stats=False, exclude_budget=False, note=None, tags=None,
           happened_at=None):
    payload = {
        "syncId": sync_id,
        "type": tx_type,
        "amount": amount,
        "happenedAt": happened_at or datetime.now(timezone.utc).isoformat(),
        "note": note or sync_id,
        "categoryName": "餐饮",
        "excludeFromStats": exclude_stats,
        "excludeFromBudget": exclude_budget,
        "reimbursementStatus": status,
        "reimbursedAmount": reimbursed,
    }
    if tags:
        payload["tags"] = tags
    upsert_tx(
        db,
        ledger_id=LEDGER_PK,
        user_id=user.id,
        source_change_id=abs(hash(sync_id)) % 100000,
        payload=payload,
    )


def seed(db, user):
    """四笔支出 + 一笔标记不计收支的支出 + 一笔收入:
    tx-pending  100 报销中          → 计 0
    tx-done     100 已报销 30       → 计 70
    tx-over     50  已报销 80(超报) → 计 0(负数截断)
    tx-plain    40  不涉报销        → 计 40
    tx-flag     999 标记不计收支    → 不计
    tx-income   200 收入            → 计 200
    """
    # 标签统计从 user_tag_projection 出发,先有标签行才有输出。
    db.add_all([
        UserTagProjection(user_id=user.id, sync_id="tag-rb", name="报销", source_change_id=1),
        UserTagProjection(user_id=user.id, sync_id="tag-daily", name="日用", source_change_id=2),
    ])
    db.commit()
    add_tx(db, user, "tx-pending", "expense", 100, status=1, tags=["报销"])
    add_tx(db, user, "tx-done", "expense", 100, status=2, reimbursed=30, tags=["报销"])
    add_tx(db, user, "tx-over", "expense", 50, status=2, reimbursed=80)
    add_tx(db, user, "tx-plain", "expense", 40, tags=["日用"])
    add_tx(db, user, "tx-flag", "expense", 999, exclude_stats=True, exclude_budget=True)
    add_tx(db, user, "tx-income", "income", 200)
    db.commit()


EXPECTED_EXPENSE = 110.0  # 0 + 70 + 0 + 40


def test_projection_totals_uses_reimbursement_net_amount():
    db, user = make_db()
    seed(db, user)

    count, income, expense, balance_all, _latest = _projection_totals(db, LEDGER_PK)

    assert count == 6  # 笔数不过滤标记笔
    assert expense == EXPECTED_EXPENSE
    assert income == 200.0
    # 余额=钱的位置:不折算报销、不排除标记笔 → 200 - (100+100+50+40+999)
    assert balance_all == 200.0 - 1289.0


def test_analytics_expense_uses_reimbursement_net_amount():
    db, user = make_db()
    seed(db, user)

    out = workspace_analytics(
        scope="year",
        metric="expense",
        period=None,
        ledger_id=LEDGER_EXT,
        user_id=None,
        tz_offset_minutes=0,
        natural_month=False,
        _scopes=set(),
        current_user=user,
        db=db,
    )
    assert out.summary.expense_total == EXPECTED_EXPENSE
    assert out.summary.income_total == 200.0
    # series 是同一个循环里累加的,合计必须回到 summary(否则两处口径又分叉)
    assert round(sum(item.expense for item in out.series), 6) == EXPECTED_EXPENSE


def test_tag_stats_use_reimbursement_net_amount():
    db, user = make_db()
    seed(db, user)

    rows = list_workspace_tags(
        ledger_id=LEDGER_EXT,
        user_id=None,
        q=None,
        limit=500,
        offset=0,
        _scopes=set(),
        current_user=user,
        db=db,
    )
    by_name = {row.name: row for row in rows}

    # 「报销」标签下:报销中计 0 + 已报销 70
    assert by_name["报销"].expense_total == 70.0
    assert by_name["日用"].expense_total == 40.0


def test_budget_usage_uses_reimbursement_net_amount():
    db, user = make_db()
    seed(db, user)
    db.add(
        ReadBudgetProjection(
            ledger_id=LEDGER_PK,
            sync_id="bud-total",
            user_id=user.id,
            budget_type="total",
            category_sync_id=None,
            amount=1000.0,
            period="monthly",
            start_day=1,
            enabled=True,
            source_change_id=1,
        )
    )
    db.commit()

    out = list_budgets_usage(
        ledger_external_id=LEDGER_EXT,
        _scopes=set(),
        current_user=user,
        db=db,
    )
    assert len(out.items) == 1
    # 全部支出都是"今天",落在当前计费周期内。
    assert round(out.items[0].used, 6) == EXPECTED_EXPENSE


def test_only_reimbursement_rows_change_when_status_changes():
    """把已报销那笔改回"不涉报销",支出应回到全额 —— 反向验证折算真的生效。"""
    db, user = make_db()
    add_tx(db, user, "tx-a", "expense", 100, status=2, reimbursed=30)
    db.commit()
    assert _projection_totals(db, LEDGER_PK)[2] == 70.0

    add_tx(db, user, "tx-a", "expense", 100, status=0, reimbursed=30)
    db.commit()
    assert _projection_totals(db, LEDGER_PK)[2] == 100.0
