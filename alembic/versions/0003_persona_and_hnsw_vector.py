"""add persona metadata columns, persona_revisions table, and partial HNSW 768d vector index

Revision ID: 0003_persona_and_hnsw_vector
Revises: 0002_add_recall_history
Create Date: 2026-12-05 08:50:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_persona_and_hnsw_vector"
down_revision: Union[str, Sequence[str], None] = "0002_add_recall_history"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

IS_DESTRUCTIVE: bool = False


def upgrade() -> None:
    op.add_column("users", sa.Column("about_me_updated_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "users",
        sa.Column("about_me_status", sa.String(length=24), nullable=False, server_default="idle"),
    )
    op.add_column("users", sa.Column("about_me_error", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("about_me_model", sa.String(length=128), nullable=True))

    op.create_table(
        "persona_revisions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("about_me_text", sa.Text(), nullable=False),
        sa.Column(
            "source_note_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("notes.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("change_reason", sa.String(length=64), nullable=False),
        sa.Column("model_used", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_persona_revisions_user_id", "persona_revisions", ["user_id"])
    op.create_index("ix_persona_revisions_user_created", "persona_revisions", ["user_id", "created_at"])

    # Approximate Nearest Neighbor HNSW index for 768-dim vectors while preserving flexible Vector() dim support
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_note_chunks_embedding_hnsw_768
        ON note_chunks
        USING hnsw ((embedding::vector(768)) vector_cosine_ops)
        WITH (m = 16, ef_construction = 64)
        WHERE embedding_dim = 768 AND embedding IS NOT NULL
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_note_chunks_embedding_hnsw_768")
    op.drop_index("ix_persona_revisions_user_created", table_name="persona_revisions")
    op.drop_index("ix_persona_revisions_user_id", table_name="persona_revisions")
    op.drop_table("persona_revisions")
    op.drop_column("users", "about_me_model")
    op.drop_column("users", "about_me_error")
    op.drop_column("users", "about_me_status")
    op.drop_column("users", "about_me_updated_at")
