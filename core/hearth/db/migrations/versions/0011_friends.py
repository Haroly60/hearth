"""pinned certificates of sync peers; friends (track exchange)

Revision ID: 0011
Revises: 0010
"""
import sqlalchemy as sa
from alembic import op

revision = '0011'
down_revision = '0010'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('sync_peers', sa.Column('cert', sa.Text(), nullable=True))
    op.create_table('friends',
    sa.Column('device_id', sa.String(), nullable=False),
    sa.Column('name', sa.String(), nullable=False),
    sa.Column('url', sa.String(), nullable=False),
    sa.Column('cert', sa.Text(), nullable=False),
    sa.Column('token', sa.String(), nullable=False),
    sa.Column('in_hash', sa.String(), nullable=False),
    sa.Column('created_at', sa.Integer(), nullable=False),
    sa.Column('last_seen_at', sa.Integer(), nullable=True),
    sa.Column('got', sa.Integer(), nullable=False),
    sa.Column('given', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('device_id')
    )
    op.create_index('ix_friends_in_hash', 'friends', ['in_hash'])


def downgrade() -> None:
    op.drop_table('friends')
    op.drop_column('sync_peers', 'cert')
