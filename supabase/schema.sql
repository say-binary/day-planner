-- Day Planner: one row per user holding their planner data as JSON.
create table if not exists public.planner_state (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

-- Row-level security: each signed-in user can only see and change their own row.
alter table public.planner_state enable row level security;

create policy "read own planner"   on public.planner_state for select using (auth.uid() = user_id);
create policy "insert own planner" on public.planner_state for insert with check (auth.uid() = user_id);
create policy "update own planner" on public.planner_state for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
