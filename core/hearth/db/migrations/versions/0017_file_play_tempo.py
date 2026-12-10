"""files.play_tempo: a sped-up upload with the pitch kept, played stretched by this (ingest/speedcheck.py)

Revision ID: 0017
Revises: 0016
"""
import sqlalchemy as sa
from alembic import op

revision = '0017'
down_revision = '0016'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('files') as b:
        b.add_column(sa.Column('play_tempo', sa.Float(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('files') as b:
        b.drop_column('play_tempo')
