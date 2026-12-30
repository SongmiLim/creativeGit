-- Criteria that new projects start with. Added after schema-rubrics.sql.
-- Versions are only added, never changed. Version 1 is what rubrics/starter-v1.json said at that time.

create table common_rubrics (
  number integer primary key check (number > 0),
  criteria jsonb not null,
  note text not null check (char_length(note) <= 500),
  author text not null check (char_length(author) <= 40),
  proposal_id text,                            -- where it came from; that project may be deleted later
  created_at timestamptz not null
);

alter table common_rubrics enable row level security;
