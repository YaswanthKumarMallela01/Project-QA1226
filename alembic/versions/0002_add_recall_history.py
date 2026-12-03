"""add recall_history table for persistent per-account recall search history

Revision ID: 0002_add_recall_history
Revises: 0001_initial_schema
Create Date: 2026-12-03 05:15:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_add_recall_history"
down_revision: Union[str, Sequence[str], None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

IS_DESTRUCTIVE: bool = False


def upgrade() -> None:
    op.create_table(
        "recall_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("query", sa.Text(), nullable=False),
        sa.Column("scope_mode", sa.String(length=16), nullable=False, server_default="all"),
        sa.Column("scope_label", sa.Text(), nullable=False, server_default="All memories"),
        sa.Column("selected_author", sa.Text(), nullable=True),
        sa.Column("selected_note_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("notes.id", ondelete="SET NULL"), nullable=True),
        sa.Column("extra_scope_type", sa.String(length=32), nullable=True),
        sa.Column("extra_scope_value", sa.Text(), nullable=True),
        sa.Column("allow_general", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("response_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_recall_history_user_id", "recall_history", ["user_id"])
    op.create_index("ix_recall_history_user_created", "recall_history", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_recall_history_user_created", table_name="recall_history")
    op.drop_index("ix_recall_history_user_id", table_name="recall_history")
    op.drop_table("recall_history")
