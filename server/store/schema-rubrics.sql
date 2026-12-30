-- Evaluation criteria and the proposals to change them. Added after schema.sql, which must be there.

create table rubrics (
  project_id text not null references projects (id) on delete cascade,
  number integer not null check (number > 0),  -- versions are only added, never changed (I11)
  criteria jsonb not null,
  note text not null check (char_length(note) <= 500),
  author text not null check (char_length(author) <= 40),
  by_owner boolean not null,
  proposal_id text unique,                     -- the proposal this version came from
  created_at timestamptz not null,
  primary key (project_id, number)
);

create table proposals (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  based_on integer not null,                   -- version of the criteria the AI saw
  feedback_ids jsonb not null,                 -- everything the AI was given
  groups jsonb not null,                       -- how the AI sorted the feedback
  items jsonb not null,
  decisions jsonb,                             -- one per item, written once by a person (I12)
  is_mock boolean not null,
  model text,
  config jsonb,
  actual_prompt text,
  error text,
  duration_ms integer,
  created_at timestamptz not null,
  foreign key (project_id, based_on) references rubrics (project_id, number) deferrable initially deferred
);
create index on proposals (project_id);
alter table rubrics add foreign key (proposal_id) references proposals (id) deferrable initially deferred;

alter table rubrics enable row level security;
alter table proposals enable row level security;
