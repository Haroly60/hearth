"""ingest_items.asked_at: the newest request is searched first

Revision ID: 0014
Revises: 0013
"""
import sqlalchemy as sa
from alembic import op

revision = '0014'
down_revision = '0013'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('ingest_items', sa.Column('asked_at', sa.Integer(), nullable=False, server_default='0'))
    # what was already waiting keeps its old order (one request, oldest first): asked_at = 1 for all of it
    op.execute("UPDATE ingest_items SET asked_at = 1 WHERE origin NOT IN ('flow', 'listen', 'verify')")


def downgrade() -> None:
    op.drop_column('ingest_items', 'asked_at')
