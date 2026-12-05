"""报销单(claim)M3 的投影写入、快照输出与 mutator 规则。

M3 的几处高风险点:
1. **receivedAt 是 date-only**:不能带时间与时区,否则两端互相推动会来回变
   化;projection 与 snapshot 都必须是 `YYYY-MM-DD`。
2. **缺键保留**:旧客户端改说明时 payload 不带总额 / 账户 / 状态,merge 必须
   从既有行补回,不能冲成默认值。
3. **撤销是 status=voided,不是删行**:行要留着做审计与覆盖链对照。
4. **voided 单向**:不能改回 active,回退走 M4 的冲销。

不依赖 FastAPI,直接建 SQLite 内存库调 projection / snapshot / mutator。
"""
import pytest
from datetime import datetime, timezone

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from src.database import Base
from src.models import Ledger, ReimbursementClaimProjection, SyncChange
from src.snapshot_builder import build
from src.snapshot_mutator import (
    create_reimbursement_claim,
    delete_reimbursement_claim,
    update_reimbursement_claim,
)
from src.sync_applier import apply_change_to_projection

USER_ID = "u-m3"
LEDGER_ID = "L-m3"
CLAIM_ID = "clm-1"


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    db.add(Ledger(id=LEDGER_ID, user_id=USER_ID, external_id="ext-m3", name="A"))
    db.commit()
    return db


def push(db, payload, action="upsert", sync_id=CLAIM_ID):
    change = SyncChange(
        user_id=USER_ID,
        ledger_id=LEDGER_ID,
        scope="ledger",
        entity_type="reimbursement_claim",
        entity_sync_id=sync_id,
        action=action,
        payload_json={"syncId": sync_id, **payload},
        updated_at=datetime.now(timezone.utc),
    )
    db.add(change)
    db.commit()
    apply_change_to_projection(
        db, ledger_id=LEDGER_ID, ledger_owner_id=USER_ID, change=change
    )
    db.commit()


def claim_row(db, sync_id=CLAIM_ID):
    return db.scalar(
        select(ReimbursementClaimProjection).where(
            ReimbursementClaimProjection.sync_id == sync_id
        )
    )


def claim_in_snapshot(db, sync_id=CLAIM_ID):
    claims = build(db, db.get(Ledger, LEDGER_ID))["claims"]
    matches = [c for c in claims if c["syncId"] == sync_id]
    assert matches, f"snapshot 里没有 {sync_id}"
    return matches[0]


FULL = {
    "receivedAt": "2026-03-05",
    "totalReceived": 500.0,
    "currencyCode": "CNY",
    "amount": 620.0,
    "accountId": "acc-1",
    "note": "三月报销",
    "status": "active",
    "createdAt": "2026-03-05T02:00:00+00:00",
}


def test_upsert_writes_projection_and_snapshot():
    db = make_db()
    push(db, FULL)

    row = claim_row(db)
    assert row is not None
    assert row.received_at.isoformat() == "2026-03-05"
    assert row.total_received == 500.0
    assert row.amount == 620.0
    assert row.account_sync_id == "acc-1"
    assert row.status == "active"

    item = claim_in_snapshot(db)
    assert item["receivedAt"] == "2026-03-05"
    assert item["totalReceived"] == 500.0
    assert item["accountId"] == "acc-1"
    assert item["status"] == "active"


def test_timestamp_payload_is_truncated_to_date():
    """带时间的 receivedAt 也归一到 date-only —— 两端不会来回变。"""
    db = make_db()
    push(db, {**FULL, "receivedAt": "2026-03-05T23:30:00+08:00"})
    assert claim_row(db).received_at.isoformat() == "2026-03-05"
    assert claim_in_snapshot(db)["receivedAt"] == "2026-03-05"


def test_partial_update_keeps_untouched_fields():
    db = make_db()
    push(db, FULL)
    # 旧客户端只改说明
    push(db, {"note": "改个备注"})

    row = claim_row(db)
    assert row.note == "改个备注"
    assert row.total_received == 500.0
    assert row.amount == 620.0
    assert row.account_sync_id == "acc-1"
    assert row.status == "active"


def test_null_account_becomes_empty_string_in_snapshot():
    db = make_db()
    push(db, {**FULL, "accountId": ""})
    assert claim_row(db).account_sync_id is None
    assert claim_in_snapshot(db)["accountId"] == ""


def test_delete_removes_row():
    db = make_db()
    push(db, FULL)
    push(db, {}, action="delete")
    assert claim_row(db) is None
    assert build(db, db.get(Ledger, LEDGER_ID))["claims"] == []


def test_overwrite_marks_voided_with_supersede_link():
    """M4：手机端覆盖后推的是 update(partial)，只带 status + supersededBySyncId。

    其余字段必须由 merge 从既有行补回，否则一次覆盖会把单据金额、账户、
    备注全冲掉。
    """
    db = make_db()
    push(db, FULL)
    push(db, {"status": "voided", "supersededBySyncId": "clm-2"})

    row = claim_row(db)
    assert row.status == "voided"
    assert row.superseded_by_sync_id == "clm-2"
    assert row.total_received == 500.0
    assert row.amount == 620.0
    assert row.account_sync_id == "acc-1"
    assert row.note == "三月报销"

    item = claim_in_snapshot(db)
    assert item["status"] == "voided"
    assert item["supersededBySyncId"] == "clm-2"
    assert item["totalReceived"] == 500.0


def test_mutator_create_validates_and_defaults():
    snapshot = {"version": 2, "items": [], "accounts": [], "categories": [],
                "tags": [], "members": [], "budgets": [], "claims": []}
    target, claim_id = create_reimbursement_claim(
        snapshot,
        {
            "received_at": "2026-04-01T10:00:00",
            "total_received": 100.0,
            "amount": 120.0,
            "account_id": None,
            "note": None,
        },
    )
    claim = next(c for c in target["claims"] if c["syncId"] == claim_id)
    assert claim_id.startswith("clm")
    assert claim["receivedAt"] == "2026-04-01"
    assert claim["currencyCode"] == "CNY"
    assert claim["accountId"] == ""
    assert claim["status"] == "active"
    assert "note" not in claim

    with pytest.raises(ValueError):
        create_reimbursement_claim(
            {"version": 2, "claims": []},
            {"received_at": "2026-04-01", "total_received": 0, "amount": 1},
        )


def test_mutator_voided_is_one_way():
    snapshot = {"version": 2, "claims": []}
    target, claim_id = create_reimbursement_claim(
        snapshot,
        {"received_at": "2026-04-02", "total_received": 10, "amount": 20},
    )
    target = update_reimbursement_claim(target, claim_id, {"status": "voided"})
    claim = next(c for c in target["claims"] if c["syncId"] == claim_id)
    assert claim["status"] == "voided"

    with pytest.raises(ValueError):
        update_reimbursement_claim(target, claim_id, {"status": "active"})


def test_mutator_delete_removes_claim():
    snapshot = {"version": 2, "claims": []}
    target, claim_id = create_reimbursement_claim(
        snapshot,
        {"received_at": "2026-04-03", "total_received": 5, "amount": 6},
    )
    target = delete_reimbursement_claim(target, claim_id, {})
    assert target["claims"] == []
