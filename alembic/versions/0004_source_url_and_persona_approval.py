"""add source_url and persona_status columns to notes

Revision ID: 0004_source_url_and_persona
Revises: 0003_persona_and_hnsw_vector
Create Date: 2026-12-20 08:40:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0004_source_url_and_persona"
down_revision: Union[str, Sequence[str], None] = "0003_persona_and_hnsw_vector"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

IS_DESTRUCTIVE: bool = False


def upgrade() -> None:
    op.add_column("notes", sa.Column("source_url", sa.Text(), nullable=True))
    op.add_column(
        "notes",
        sa.Column("persona_status", sa.String(length=24), nullable=False, server_default="pending"),
    )
    # Existing enriched notes were already folded into About Me before manual approval existed.
    op.execute("UPDATE notes SET persona_status = 'approved' WHERE enrichment_status = 'completed'")
    # Migrate any bare HTTP(S) URLs accidentally saved as source_title into source_url cleanly.
    op.execute(
        """
        UPDATE notes
        SET source_url = source_title,
            source_title = NULL
        WHERE source_url IS NULL
          AND source_title IS NOT NULL
          AND source_title ~ '^https?://\\S+$'
        """
    )


def downgrade() -> None:
    op.drop_column("notes", "persona_status")
    op.drop_column("notes", "source_url")
