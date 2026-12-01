"""sync peers (node side) and paired-device tokens (hub side)

Revision ID: 0006
Revises: 0005
"""
import sqlalchemy as sa
from alembic import op

revision = '0006'
down_revision = '0005'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('sync_peers',
    sa.Column('device_id', sa.String(), nullable=False),
    sa.Column('url', sa.String(), nullable=False),
    sa.Column('token', sa.String(), nullable=False),
    sa.Column('name', sa.String(), nullable=False),
    sa.Column('pulled_seq', sa.Integer(), nullable=False),
    sa.Column('pushed_seq', sa.Integer(), nullable=False),
    sa.Column('last_sync_at', sa.Integer(), nullable=True),
    sa.Column('last_error', sa.Text(), nullable=True),
    sa.PrimaryKeyConstraint('device_id')
    )
    op.create_table('peer_tokens',
    sa.Column('token_hash', sa.String(), nullable=False),
    sa.Column('device_id', sa.String(), nullable=False),
    sa.Column('user_id', sa.String(), nullable=False),
    sa.Column('name', sa.String(), nullable=False),
    sa.Column('created_at', sa.Integer(), nullable=False),
    sa.Column('acked_seq', sa.Integer(), nullable=False),
    sa.Column('last_seen_at', sa.Integer(), nullable=True),
    sa.Column('revoked', sa.Boolean(), nullable=False),
    sa.PrimaryKeyConstraint('token_hash')
    )
    op.create_index('ix_peer_tokens_device_id', 'peer_tokens', ['device_id'])


def downgrade() -> None:
    op.drop_index('ix_peer_tokens_device_id', 'peer_tokens')
    op.drop_table('peer_tokens')
    op.drop_table('sync_peers')
