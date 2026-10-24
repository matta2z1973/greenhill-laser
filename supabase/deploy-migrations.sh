#!/usr/bin/env bash
# Apply new migrations in supabase/migrations/ to the hosted database.
# Run by .github/workflows/supabase-migrations.yml; needs SUPABASE_DB_URL (Session pooler URI,
# password percent-encoded).
set -euo pipefail
: "${SUPABASE_DB_URL:?SUPABASE_DB_URL is not set}"
SUPABASE="${SUPABASE:-supabase}"
cd "$(dirname "$0")/.."  # the CLI expects to run next to the supabase/ folder

# These were applied by hand in the SQL Editor before migrations were deployed automatically.
# Recording them (a no-op once recorded) stops `db push` from running them a second time.
"$SUPABASE" migration repair --status applied --db-url "$SUPABASE_DB_URL" --yes \
  20261023000000 20261023000100 20261023000200 20261023000300 \
  20261023000400 20261023000500 20261024000000

"$SUPABASE" db push --db-url "$SUPABASE_DB_URL" --yes
