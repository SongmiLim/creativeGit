-- Personal criteria of a browser, and AI proposals for the common criteria. Added after schema-common.sql.

create table criteria_records (
  id text primary key,
  kind text not null check (kind in ('personal', 'proposal')),
  creator_id text not null references creators (id),
  body jsonb not null,                         -- written once
  decisions jsonb,                             -- proposal: one per item, written once by the owner (I12)
  removed_at timestamptz,                      -- personal: no longer used; the text stays
  created_at timestamptz not null,
  check (kind = 'proposal' or decisions is null),
  check (kind = 'personal' or removed_at is null)
);
create index on criteria_records (creator_id);

alter table criteria_records enable row level security;
