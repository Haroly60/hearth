"""files.play_rate: a sped-up upload is played at this speed (ingest/speedcheck.py), pitch with it

Revision ID: 0016
Revises: 0015
"""
import sqlalchemy as sa
from alembic import op

revision = '0016'
down_revision = '0015'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('files') as b:
        b.add_column(sa.Column('play_rate', sa.Float(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('files') as b:
        b.drop_column('play_rate')
