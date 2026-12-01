"""tracks.merged_into + pending_deletes (deletions from other devices wait for confirmation)

Revision ID: 0008
Revises: 0007
"""
import sqlalchemy as sa
from alembic import op

revision = '0008'
down_revision = '0007'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('tracks') as b:
        b.add_column(sa.Column('merged_into', sa.String(), nullable=True))
    op.create_table('pending_deletes',
    sa.Column('track_id', sa.String(), nullable=False),
    sa.Column('device_id', sa.String(), nullable=False),
    sa.Column('hlc', sa.String(), nullable=False),
    sa.Column('at', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('track_id')
    )


def downgrade() -> None:
    op.drop_table('pending_deletes')
    with op.batch_alter_table('tracks') as b:
        b.drop_column('merged_into')
