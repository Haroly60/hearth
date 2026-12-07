"""complaints: «Не та версия» — what is wrong with a track's file, what was tried instead, what is right

Revision ID: 0015
Revises: 0014
"""
import sqlalchemy as sa
from alembic import op

revision = '0015'
down_revision = '0014'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'complaints',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('user_id', sa.String(), nullable=False, index=True),
        sa.Column('track_id', sa.String(), nullable=True, index=True),
        sa.Column('deezer_id', sa.String(), nullable=True, index=True),
        sa.Column('title', sa.String(), nullable=False),
        sa.Column('artists_json', sa.JSON(), nullable=False),
        sa.Column('kind', sa.String(), nullable=False),
        sa.Column('detail', sa.String(), nullable=True),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('at_ms', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(), nullable=False),
        sa.Column('message', sa.Text(), nullable=True),
        sa.Column('item_id', sa.String(), nullable=True),
        sa.Column('canon_json', sa.JSON(), nullable=True),
        sa.Column('exclude_json', sa.JSON(), nullable=False),
        sa.Column('versions_json', sa.JSON(), nullable=False),
        sa.Column('current_json', sa.JSON(), nullable=True),
        sa.Column('good_json', sa.JSON(), nullable=True),
        sa.Column('log_json', sa.JSON(), nullable=True),
        sa.Column('created_at', sa.Integer(), nullable=False),
        sa.Column('updated_at', sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('complaints')
