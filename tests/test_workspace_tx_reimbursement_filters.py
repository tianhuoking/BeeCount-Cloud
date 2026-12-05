"""GET /read/workspace/transactions 的报销 / 承担成员过滤参数(M5)。

web 端三处 UI 需求都依赖这三个参数:
1. 登记到账时列"待报销"交易 → reimbursement_status=1
2. 单据详情列被覆盖交易 → reimbursement_claim_sync_id
3. 明细页按承担成员筛选 → member_sync_id(空串 = 只筛"本人")

为什么直接调路由函数而不是 TestClient:本机 Windows 上 TestClient 需要
asyncio 事件循环的 socketpair,受限环境下 socket.accept 会永久阻塞(实测
20s 无返回)。过滤逻辑全在同步 SQL 组装里,直接调函数覆盖等价且稳定。
"""
from __future__ import annotations

import inspect
from datetime import datetime, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src.database import Base
from src.models import Ledger, LedgerMember, User
from src.projection import upsert_tx
from src.routers.read.workspace import list_workspace_transactions


LEDGER_PK = "led-pk-m5"
LEDGER_EXT = "led-m5"


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    user = User(email="m5@example.com", password_hash="x", is_admin=False, is_enabled=True)
    db.add(user)
    db.flush()
    db.add(
        Ledger(
            id=LEDGER_PK,
            user_id=user.id,
            external_id=LEDGER_EXT,
            name="报销测试账本",
            currency="CNY",
        )
    )
    # 非 admin 的可见性走 LedgerMember(共享账本维度),不给成员行就查不到账本。
    db.add(LedgerMember(ledger_id=LEDGER_PK, user_id=user.id, role="owner"))
    db.commit()
    return db, user


def seed(db, user):
    """三笔支出:
    tx-pending  成员 m-x,报销中(1)
    tx-done     本人,已报销(2),实收 50,归属单据 c-1
    tx-plain    成员 m-x,非报销(0)
    """
    rows = [
        ("tx-pending", 125.6, "m-x", 1, 0.0, ""),
        ("tx-done", 80.0, "", 2, 50.0, "c-1"),
        ("tx-plain", 30.0, "m-x", 0, 0.0, ""),
    ]
    for idx, (sync_id, amount, member, status, reimbursed, claim) in enumerate(rows):
        upsert_tx(
            db,
            ledger_id=LEDGER_PK,
            user_id=user.id,
            source_change_id=idx + 1,
            payload={
                "syncId": sync_id,
                "type": "expense",
                "amount": amount,
                "happenedAt": f"2026-10-{9 + idx:02d}T02:00:00+00:00",
                "note": sync_id,
                "memberId": member,
                "reimbursementStatus": status,
                "reimbursedAmount": reimbursed,
                "reimbursementClaimId": claim,
            },
        )
    db.commit()


# 路由函数的 Query(...) 默认值只在依赖注入时生效;直接调用必须把每个参数
# 都显式给出来,否则拿到的是 Query 对象而不是 None。
_DEFAULTS = {
    "ledger_id": LEDGER_EXT,
    "user_id": None,
    "tx_type": None,
    "account_name": None,
    "q": None,
    "tx_sync_id": None,
    "tag_sync_id": None,
    "category_sync_id": None,
    "account_sync_id": None,
    "amount_min": None,
    "amount_max": None,
    "date_from": None,
    "date_to": None,
    "reimbursement_status": None,
    "reimbursement_claim_sync_id": None,
    "member_sync_id": None,
    "limit": 50,
    "offset": 0,
}


def call(db, user, **overrides):
    params = dict(_DEFAULTS)
    params.update(overrides)
    accepted = set(inspect.signature(list_workspace_transactions).parameters)
    unknown = set(params) - accepted
    assert not unknown, f"路由签名变了,测试需要同步: {unknown}"
    return list_workspace_transactions(
        **params,
        _scopes=set(),
        current_user=user,
        db=db,
    )


def ids(page) -> list[str]:
    return [item.id for item in page.items]


def setup():
    db, user = make_db()
    seed(db, user)
    return db, user


def test_no_filter_returns_all():
    db, user = setup()
    assert sorted(ids(call(db, user))) == ["tx-done", "tx-pending", "tx-plain"]


def test_filter_by_reimbursement_status():
    db, user = setup()
    assert ids(call(db, user, reimbursement_status=1)) == ["tx-pending"]
    assert ids(call(db, user, reimbursement_status=2)) == ["tx-done"]
    assert ids(call(db, user, reimbursement_status=0)) == ["tx-plain"]


def test_filter_by_claim_sync_id():
    db, user = setup()
    assert ids(call(db, user, reimbursement_claim_sync_id="c-1")) == ["tx-done"]
    assert ids(call(db, user, reimbursement_claim_sync_id="c-404")) == []


def test_filter_by_member_sync_id():
    db, user = setup()
    assert sorted(ids(call(db, user, member_sync_id="m-x"))) == ["tx-pending", "tx-plain"]


def test_member_empty_string_means_self():
    """空串 = 只筛"本人"(member_sync_id IS NULL),不是"不过滤"。"""
    db, user = setup()
    assert ids(call(db, user, member_sync_id="")) == ["tx-done"]


def test_items_still_carry_four_fields_when_filtered():
    db, user = setup()
    item = call(db, user, reimbursement_status=2).items[0]
    assert item.member_sync_id is None
    assert item.reimbursement_status == 2
    assert item.reimbursed_amount == 50.0
    assert item.reimbursement_claim_sync_id == "c-1"


def test_filters_combine():
    """成员 m-x 且非报销 —— 只有 tx-plain;任一条件失效会返回 2 条。"""
    db, user = setup()
    assert ids(call(db, user, member_sync_id="m-x", reimbursement_status=0)) == ["tx-plain"]


def test_total_matches_filtered_count():
    """total 必须跟过滤后的计数一致(前端分页依赖它)。"""
    db, user = setup()
    page = call(db, user, member_sync_id="m-x")
    assert page.total == 2
    assert len(page.items) == 2
