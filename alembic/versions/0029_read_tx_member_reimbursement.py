"""Add member / reimbursement columns to read_tx_projection.

M2 交易字段同步:承担成员与报销状态。四列均允许旧数据以默认值存在——
``member_sync_id`` / ``reimbursement_claim_sync_id`` 为 NULL 分别表示
"本人"与"无报销单"(与手机端 transactions 的 IS NULL 语义一致),
``reimbursement_status`` 与 ``reimbursed_amount`` 用 0 兜底。

读写不重建表:ADD COLUMN 在 SQLite 与 PostgreSQL 上都是原生化。
"""
from alembic import op
import sqlalchemy as sa


revision = "0029_read_tx_member_reimbursement"
down_revision = "0028_user_member_projection"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "read_tx_projection",
        sa.Column("member_sync_id", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "read_tx_projection",
        sa.Column(
            "reimbursement_status",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "read_tx_projection",
        sa.Column(
            "reimbursed_amount",
            sa.Float(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "read_tx_projection",
        sa.Column("reimbursement_claim_sync_id", sa.String(length=255), nullable=True),
    )
    # 成员维度统计与过滤(M5 web)按 (ledger_id, member_sync_id) 走索引,
    # 避免逐账本全表扫。
    op.create_index(
        "ix_read_tx_ledger_member",
        "read_tx_projection",
        ["ledger_id", "member_sync_id"],
    )


def downgrade():
    op.drop_index("ix_read_tx_ledger_member", table_name="read_tx_projection")
    op.drop_column("read_tx_projection", "reimbursement_claim_sync_id")
    op.drop_column("read_tx_projection", "reimbursed_amount")
    op.drop_column("read_tx_projection", "reimbursement_status")
    op.drop_column("read_tx_projection", "member_sync_id")
