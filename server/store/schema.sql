-- Creative Git tables. Run once by `npm run db:setup`, and by the local test database.
-- The rules (I numbers) are explained in docs/DATA_MODEL.md.

create table creators (
  id text primary key,
  key_hash text unique,                      -- sha256 of the browser's key; null for the site owner
  is_owner boolean not null default false,
  created_at timestamptz not null
);
create unique index one_owner on creators (is_owner) where is_owner;

create table projects (
  id text primary key,
  creator_id text not null references creators (id),
  name text not null check (char_length(name) between 1 and 80),
  forked_from text,                          -- name of the project this one was copied from
  hidden boolean not null default false,     -- by the site owner
  ready boolean not null default true,       -- false while its images are still being copied
  head_branch text,
  head_commit text,
  created_at timestamptz not null,
  check (num_nonnulls(head_branch, head_commit) = 1)                                   -- I9
);
create index on projects (creator_id);

create table assets (
  project_id text not null references projects (id) on delete cascade,
  id text not null check (id ~ '^[0-9a-f]{64}$'),                                      -- sha256 of the original
  mime text not null check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  bytes integer not null check (bytes > 0),
  thumb_bytes integer not null check (thumb_bytes > 0),
  stored boolean not null default false,     -- true once the uploaded file has been checked
  created_at timestamptz not null,
  primary key (project_id, id)
);

create table sessions (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  base_commit_id text not null,
  incoming_commit_id text not null,
  start_branch text,                         -- null when HEAD was detached
  start_tip text not null,
  user_intent text not null check (char_length(user_intent) <= 4000),
  status text not null check (status in ('draft', 'running', 'review', 'error', 'approved', 'cancelled')),
  selected_attempt_id text,
  merged_commit_id text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (project_id, id),
  check ((status = 'approved') = (merged_commit_id is not null))
);

create table attempts (
  id text primary key,
  project_id text not null,
  session_id text not null,
  number integer not null,
  mode text not null check (mode in ('initial', 'regenerate', 'revise', 'import')),
  status text not null check (status in ('running', 'succeeded', 'failed', 'cancelled')),
  parent_attempt_id text,
  repeated_attempt_id text,
  user_intent text not null check (char_length(user_intent) <= 4000),
  used_feedback_ids jsonb not null,
  input_asset_ids jsonb not null,
  config jsonb,
  asset_id text,
  is_mock boolean not null,
  model text,
  parameters jsonb,
  seed bigint,
  actual_prompt text,
  plan jsonb,
  cost double precision,
  duration_ms integer,
  error text,
  draft_note text not null check (char_length(draft_note) <= 4000),
  created_at timestamptz not null,
  evaluation jsonb,
  feedback jsonb not null,
  unique (session_id, number),
  unique (session_id, id),
  foreign key (project_id, session_id) references sessions (project_id, id) on delete cascade,
  foreign key (project_id, asset_id) references assets (project_id, id) deferrable initially deferred
);
create unique index one_running on attempts (session_id) where status = 'running';     -- I10

create table commits (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  seq integer not null,
  message text not null check (char_length(message) between 1 and 200),
  author text not null check (char_length(author) between 1 and 40),
  by_owner boolean not null,                 -- checked by the server, unlike the name
  asset_id text not null,
  parent_a text,
  parent_b text,
  merge_session_id text unique,                                                        -- I8
  accepted_attempt_id text,
  created_at timestamptz not null,
  unique (project_id, seq),
  unique (project_id, id),
  check (parent_a <> id and parent_b <> id),
  check (parent_b is null or parent_a is not null),                                    -- I3
  foreign key (project_id, parent_a) references commits (project_id, id),              -- I2, I6
  foreign key (project_id, parent_b) references commits (project_id, id),
  foreign key (project_id, asset_id) references assets (project_id, id) deferrable initially deferred,
  foreign key (project_id, merge_session_id) references sessions (project_id, id) deferrable initially deferred,
  foreign key (merge_session_id, accepted_attempt_id) references attempts (session_id, id) deferrable initially deferred
);

create table branches (
  project_id text not null references projects (id) on delete cascade,
  key text not null,                         -- lower-case name, so "Main" and "main" are the same
  name text not null check (key = lower(name)),
  commit_id text,                            -- null before the first commit
  archived boolean not null default false,
  created_at timestamptz not null,
  primary key (project_id, key),
  unique (project_id, name),
  foreign key (project_id, commit_id) references commits (project_id, id) deferrable initially deferred  -- I6
);

alter table projects
  add foreign key (id, head_branch) references branches (project_id, name) deferrable initially deferred,
  add foreign key (id, head_commit) references commits (project_id, id) deferrable initially deferred;
alter table sessions
  add foreign key (project_id, base_commit_id) references commits (project_id, id) deferrable initially deferred,
  add foreign key (project_id, incoming_commit_id) references commits (project_id, id) deferrable initially deferred,
  add foreign key (project_id, merged_commit_id) references commits (project_id, id) deferrable initially deferred,
  add foreign key (id, selected_attempt_id) references attempts (session_id, id) deferrable initially deferred;

-- I1: commits never change. They disappear only together with their whole project.
create function keep_commits() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and old.project_id = current_setting('creative_git.deleting_project', true) then
    return old;
  end if;
  raise exception 'Commits are never changed or deleted';
end
$$;
create trigger keep_commits before update or delete on commits for each row execute function keep_commits();

-- Supabase also offers these tables through a public web API. Without policies, that API sees nothing.
alter table creators enable row level security;
alter table projects enable row level security;
alter table assets enable row level security;
alter table sessions enable row level security;
alter table attempts enable row level security;
alter table commits enable row level security;
alter table branches enable row level security;
