"""Create reimbursement_claim_projection for M3 claim sync.

报销单(到账登记)的 ledger-scope 读模型。``status`` 承载撤销的权威状态,
撤销不物理删行;``superseded_by_sync_id`` 留给 M4 的覆盖链。

到账流水本身仍是普通 transaction,不在本表。
"""
from alembic import op
import sqlalchemy as sa


revision = "0030_reimbursement_claim_projection"
down_revision = "0029_read_tx_member_reimbursement"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "reimbursement_claim_projection",
        sa.Column("ledger_id", sa.String(length=36), nullable=False),
        sa.Column("sync_id", sa.String(length=255), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("received_at", sa.Date(), nullable=True),
        sa.Column("total_received", sa.Float(), nullable=False, server_default=sa.text("0")),
        sa.Column(
            "currency_code", sa.String(length=8), nullable=False, server_default="CNY"
        ),
        sa.Column("amount", sa.Float(), nullable=False, server_default=sa.text("0")),
        sa.Column("account_sync_id", sa.String(length=255), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "status", sa.String(length=16), nullable=False, server_default="active"
        ),
        sa.Column("superseded_by_sync_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "source_change_id", sa.BigInteger(), nullable=False, server_default=sa.text("0")
        ),
        sa.ForeignKeyConstraint(["ledger_id"], ["ledgers.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("ledger_id", "sync_id"),
    )
    op.create_index(
        "ix_reimbursement_claim_projection_user_id",
        "reimbursement_claim_projection",
        ["user_id"],
    )
    # 列表页按"账本 + 生效状态"过滤,撤销单保留在表里不展示。
    op.create_index(
        "ix_reimbursement_claim_ledger_status",
        "reimbursement_claim_projection",
        ["ledger_id", "status"],
    )


def downgrade():
    op.drop_index(
        "ix_reimbursement_claim_ledger_status",
        table_name="reimbursement_claim_projection",
    )
    op.drop_index(
        "ix_reimbursement_claim_projection_user_id",
        table_name="reimbursement_claim_projection",
    )
    op.drop_table("reimbursement_claim_projection")
