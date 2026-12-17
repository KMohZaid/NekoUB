"""Store the original names for profile name changes."""

from alembic import op
import sqlalchemy as sa

revision = "0004_saved_profile_names"
down_revision = "0003_ignored_chats"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_profile_names",
        sa.Column("user_id", sa.BigInteger(), primary_key=True),
        sa.Column("first_name", sa.Text(), nullable=False),
        sa.Column("last_name", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("saved_profile_names")
