"""Add user_member_projection(承担成员 user-global 读模型).

成员与 account / category / tag 同构:全局共用、不按账本隔离,
PK=(user_id, sync_id)。``is_self`` 用部分唯一索引兜底"一个用户至多一个
本人",写入路径必须先清旧 self 再写新行(见 projection.upsert_member)。
"""
from alembic import op
import sqlalchemy as sa


revision = "0028_user_member_projection"
down_revision = "0027_tx_attachment_gc"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_member_projection",
        sa.Column(
            "user_id",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("sync_id", sa.String(length=255), primary_key=True),
        sa.Column("name", sa.Text(), nullable=True),
        # ARGB 显示色,对齐 mobile Members.color 的 int。
        sa.Column("color", sa.Integer(), nullable=True),
        sa.Column("sort_order", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_self", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("source_change_id", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
    )
    op.create_index(
        "uq_user_member_self",
        "user_member_projection",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("is_self"),
        sqlite_where=sa.text("is_self"),
    )


def downgrade():
    op.drop_index("uq_user_member_self", table_name="user_member_projection")
    op.drop_table("user_member_projection")
