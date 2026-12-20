"""add decision_sessions table for Decision Maker

Revision ID: 0005_decision_sessions
Revises: 0004_source_url_and_persona
Create Date: 2026-12-20 17:32:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005_decision_sessions"
down_revision: Union[str, Sequence[str], None] = "0004_source_url_and_persona"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

IS_DESTRUCTIVE: bool = False


def upgrade() -> None:
    op.create_table(
        "decision_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("situation", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="clarifying"),
        sa.Column("about_me_snapshot", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "matched_notes",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "clarifying_questions",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "user_answers",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("final_response", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("model_used", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_decision_sessions_user_id", "decision_sessions", ["user_id"])
    op.create_index("ix_decision_sessions_user_created", "decision_sessions", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_decision_sessions_user_created", table_name="decision_sessions")
    op.drop_index("ix_decision_sessions_user_id", table_name="decision_sessions")
    op.drop_table("decision_sessions")
