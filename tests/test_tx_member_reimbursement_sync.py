"""交易四字段(承担成员 + 报销状态)的 merge 与快照契约。

M2 的两处高风险点:
1. **★★4 的 merge 陷阱**:旧客户端只改备注时 payload 不带四键,必须由
   merge_with_existing 从既有行补回,否则 upsert 会把成员归属与报销状态
   整体覆盖成默认值。
2. **空串语义**:memberId "" = 本人(落 NULL),必须在 merge 里保住空串
   (它是非 None 值,不会被旧值覆盖),再由 upsert_tx 归一为 NULL。

不依赖 FastAPI,直接建 SQLite 内存库调 projection / snapshot 函数。
"""
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from src.database import Base
from src.models import Ledger, ReadTxProjection
from src.projection import upsert_tx
from src.snapshot_builder import build
from src.sync_applier import merge_with_existing


USER_ID = "u-m2"
LEDGER_ID = "L-m2"
TX_ID = "tx-1"


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    db.add(Ledger(id=LEDGER_ID, user_id=USER_ID, external_id="ext-m2", name="A"))
    db.commit()
    return db


def seed_full_row(db):
    upsert_tx(
        db,
        ledger_id=LEDGER_ID,
        user_id=USER_ID,
        source_change_id=1,
        payload={
            "syncId": TX_ID,
            "type": "expense",
            "amount": 100.0,
            "happenedAt": "2026-01-01T00:00:00+00:00",
            "memberId": "m-1",
            "reimbursementStatus": 2,
            "reimbursedAmount": 88.0,
            "reimbursementClaimId": "c-1",
        },
    )
    db.commit()


def read_row(db):
    return db.scalar(
        select(ReadTxProjection).where(ReadTxProjection.sync_id == TX_ID)
    )


def test_partial_update_preserves_member_and_reimbursement():
    db = make_db()
    seed_full_row(db)

    merged = merge_with_existing(db, "transaction", LEDGER_ID, TX_ID, {"note": "改备注"})
    upsert_tx(
        db,
        ledger_id=LEDGER_ID,
        user_id=USER_ID,
        source_change_id=2,
        payload=merged,
    )
    db.commit()

    row = read_row(db)
    assert row.note == "改备注"
    assert row.member_sync_id == "m-1"
    assert row.reimbursement_status == 2
    assert row.reimbursed_amount == 88.0
    assert row.reimbursement_claim_sync_id == "c-1"


def test_empty_member_id_clears_to_null():
    db = make_db()
    seed_full_row(db)

    merged = merge_with_existing(db, "transaction", LEDGER_ID, TX_ID, {"memberId": ""})
    # 空串是非 None,merge 不会用旧值覆盖它 —— 这是"改回本人"能生效的前提。
    assert merged["memberId"] == ""
    upsert_tx(
        db,
        ledger_id=LEDGER_ID,
        user_id=USER_ID,
        source_change_id=2,
        payload=merged,
    )
    db.commit()

    row = read_row(db)
    assert row.member_sync_id is None
    # 其余三字段不受影响。
    assert row.reimbursement_status == 2
    assert row.reimbursed_amount == 88.0


def test_snapshot_item_carries_four_fields():
    db = make_db()
    seed_full_row(db)

    item = build(db, db.get(Ledger, LEDGER_ID))["items"][0]
    assert item["memberId"] == "m-1"
    assert item["reimbursementStatus"] == 2
    assert item["reimbursedAmount"] == 88.0
    assert item["reimbursementClaimId"] == "c-1"


def test_snapshot_defaults_null_to_empty_string():
    """full pull 必须下发给对端可判定的"默认值",不能靠缺键。"""
    db = make_db()
    upsert_tx(
        db,
        ledger_id=LEDGER_ID,
        user_id=USER_ID,
        source_change_id=1,
        payload={
            "syncId": TX_ID,
            "type": "expense",
            "amount": 1.0,
            "happenedAt": "2026-01-02T00:00:00+00:00",
        },
    )
    db.commit()

    item = build(db, db.get(Ledger, LEDGER_ID))["items"][0]
    assert item["memberId"] == ""
    assert item["reimbursementStatus"] == 0
    assert item["reimbursedAmount"] == 0.0
    assert item["reimbursementClaimId"] == ""
