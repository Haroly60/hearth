"""flow_cache.offered: in how many portions of «Поток» a find was put (recs/engine.py: the next one goes to another)

Revision ID: 0018
Revises: 0017
"""
import sqlalchemy as sa
from alembic import op

revision = '0018'
down_revision = '0017'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('flow_cache') as b:
        b.add_column(sa.Column('offered', sa.Integer(), nullable=False, server_default='0'))


def downgrade() -> None:
    with op.batch_alter_table('flow_cache') as b:
        b.drop_column('offered')
