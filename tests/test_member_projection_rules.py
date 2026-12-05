"""成员 user-global 投影写入的规则测试。

覆盖 M1 的三条硬约束:
1. 新成员 isSelf=true 在该用户还没有"本人"时被采纳;
2. 已有"本人"时,新来的 isSelf=true 降级为普通成员(不抢占);
3. **已存在成员**收到 isSelf 变更一律忽略 —— transactions.member_sync_id
   IS NULL 的语义是"本人",允许改判会让历史归属整体漂移;
4. delete 走投影行删除。

不依赖 FastAPI,直接构造 SyncChange 调 apply_user_change_to_projection,
建表用 Base.metadata.create_all —— 顺带验证模型与部分唯一索引定义可用。
"""
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from src.database import Base
from src.models import SyncChange, UserMemberProjection
from src.sync_applier import apply_user_change_to_projection


USER_ID = "u-member-test"


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def push(db, sync_id, payload, action="upsert"):
    change = SyncChange(
        user_id=USER_ID,
        ledger_id=None,
        scope="user",
        entity_type="member",
        entity_sync_id=sync_id,
        action=action,
        payload_json={"syncId": sync_id, **payload},
    )
    apply_user_change_to_projection(db, user_id=USER_ID, change=change)


def rows(db):
    result = db.scalars(
        select(UserMemberProjection).where(UserMemberProjection.user_id == USER_ID)
    ).all()
    return {row.sync_id: row for row in result}


def test_first_self_is_accepted():
    db = make_db()
    push(db, "m-self", {"name": "本人", "isSelf": True, "isActive": True, "sortOrder": 0})
    assert rows(db)["m-self"].is_self is True
    assert rows(db)["m-self"].name == "本人"


def test_second_self_is_demoted_to_regular_member():
    db = make_db()
    push(db, "m-self", {"name": "本人", "isSelf": True})
    push(db, "m-wife", {"name": "老婆", "isSelf": True, "sortOrder": 1})
    current = rows(db)
    assert current["m-self"].is_self is True
    assert current["m-wife"].is_self is False, "已有本人时新成员不抢占"


def test_existing_member_ignores_self_flag_change():
    db = make_db()
    push(db, "m-self", {"name": "本人", "isSelf": True})
    push(db, "m-wife", {"name": "老婆", "isSelf": False})
    # 对已存在成员推 isSelf=true:必须被忽略,否则历史 NULL 归属会改判。
    push(db, "m-wife", {"name": "老婆", "isSelf": True})
    current = rows(db)
    assert current["m-wife"].is_self is False
    assert current["m-self"].is_self is True


def test_partial_update_keeps_untouched_fields():
    db = make_db()
    push(db, "m-wife", {"name": "老婆", "color": 123, "sortOrder": 2, "isActive": True})
    push(db, "m-wife", {"name": "媳妇"})
    row = rows(db)["m-wife"]
    assert row.name == "媳妇"
    assert row.color == 123
    assert row.sort_order == 2
    assert row.is_active is True


def test_delete_removes_projection_row():
    db = make_db()
    push(db, "m-wife", {"name": "老婆"})
    push(db, "m-wife", {}, action="delete")
    assert "m-wife" not in rows(db)
