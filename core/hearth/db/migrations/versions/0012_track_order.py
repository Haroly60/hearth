"""track_order: the user's own order of the library and of liked tracks

Revision ID: 0012
Revises: 0011
"""
import sqlalchemy as sa
from alembic import op

revision = '0012'
down_revision = '0011'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('track_order',
    sa.Column('user_id', sa.String(), nullable=False),
    sa.Column('scope', sa.String(), nullable=False),
    sa.Column('track_id', sa.String(), nullable=False),
    sa.Column('position_key', sa.String(), nullable=False),
    sa.PrimaryKeyConstraint('user_id', 'scope', 'track_id')
    )


def downgrade() -> None:
    op.drop_table('track_order')
