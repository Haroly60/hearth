"""flow_cache + flow_history: «Поток» listens through a local cache, the library only gets what the user adds

Revision ID: 0009
Revises: 0008
"""
import sqlalchemy as sa
from alembic import op

revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('flow_cache',
    sa.Column('track_id', sa.String(), nullable=False),
    sa.Column('size', sa.Integer(), nullable=False),
    sa.Column('added_at', sa.Integer(), nullable=False),
    sa.Column('played_at', sa.Integer(), nullable=True),
    sa.PrimaryKeyConstraint('track_id')
    )
    op.create_table('flow_history',
    sa.Column('id', sa.String(), nullable=False),
    sa.Column('user_id', sa.String(), nullable=False),
    sa.Column('track_id', sa.String(), nullable=True),
    sa.Column('deezer_id', sa.Integer(), nullable=True),
    sa.Column('title', sa.String(), nullable=False),
    sa.Column('artists_json', sa.JSON(), nullable=False),
    sa.Column('album', sa.String(), nullable=True),
    sa.Column('cover_hash', sa.String(), nullable=True),
    sa.Column('duration_ms', sa.Integer(), nullable=False),
    sa.Column('event', sa.String(), nullable=False),
    sa.Column('played_at', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_flow_history_user_id', 'flow_history', ['user_id'])
    op.create_index('ix_flow_history_played_at', 'flow_history', ['played_at'])


def downgrade() -> None:
    op.drop_table('flow_history')
    op.drop_table('flow_cache')
