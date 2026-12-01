-- üxz Write & Translate — Private Team Schema (Supabase Postgres + Auth + RLS)
-- Run this migration once in your Supabase SQL Editor or via `supabase db push`.

-- 1. User profiles & invite/approval gating
create table if not exists public.uxz_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null default '',
  role text not null default 'member' check (role in ('admin', 'member')),
  approved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.uxz_profiles enable row level security;

create policy "Users can view own profile"
  on public.uxz_profiles
  for select
  to authenticated
  using (auth.uid() = id);

create policy "Users can update own display_name"
  on public.uxz_profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (
    auth.uid() = id
    and role = (select p.role from public.uxz_profiles p where p.id = auth.uid())
    and approved = (select p.approved from public.uxz_profiles p where p.id = auth.uid())
  );

-- 2. Singleton team configuration (safe public flags only — zero secrets!)
create table if not exists public.uxz_team_settings (
  id integer primary key default 1 check (id = 1),
  allow_self_signup boolean not null default false,
  active_llm_provider text not null default 'openrouter',
  active_llm_model text not null default 'openrouter/free',
  dual_review_enabled boolean not null default false,
  secondary_llm_model text not null default 'openrouter/free',
  enforce_zdr boolean not null default false,
  active_search_provider text not null default 'tavily',
  updated_at timestamptz not null default now()
);

insert into public.uxz_team_settings (id)
values (1)
on conflict (id) do nothing;

alter table public.uxz_team_settings enable row level security;

create policy "Anyone can check signup policy"
  on public.uxz_team_settings
  for select
  to anon, authenticated
  using (true);

-- 3. Atomic first-user Admin bootstrap & invite/approval default on signup
create or replace function public.handle_uxz_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  user_count integer;
  assigned_role text := 'member';
  is_approved boolean := false;
begin
  perform pg_advisory_xact_lock(72849104);

  select count(*) into user_count from public.uxz_profiles;
  if user_count = 0 then
    assigned_role := 'admin';
    is_approved := true;
  elsif new.invited_at is not null then
    -- Users invited explicitly by an Admin via Supabase Auth are pre-approved
    is_approved := true;
  end if;

  insert into public.uxz_profiles (id, email, display_name, role, approved)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(coalesce(new.email, ''), '@', 1)),
    assigned_role,
    is_approved
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_uxz on auth.users;
create trigger on_auth_user_created_uxz
  after insert on auth.users
  for each row execute procedure public.handle_uxz_new_user();

-- 4. Encrypted Server-Side API Keys Vault (STRICTLY NO CLIENT ACCESS!)
-- Only the Edge Function using `service_role` + `UXZ_VAULT_SECRET` can access this table.
create table if not exists public.uxz_server_secrets (
  id text primary key, -- e.g. 'llm:openrouter', 'search:tavily'
  kind text not null check (kind in ('llm', 'search')),
  provider text not null,
  encrypted_key text not null default '',
  key_preview text not null default '',
  custom_base_url text not null default '',
  default_model text not null default '',
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.uxz_server_secrets enable row level security;
revoke all on public.uxz_server_secrets from anon, authenticated;

-- 5. Synced Glossary, Writing Rules & Workspace Settings per approved user
create table if not exists public.uxz_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  terms jsonb not null default '[]'::jsonb,
  rules jsonb not null default '[]'::jsonb,
  settings jsonb,
  updated_at timestamptz not null default now()
);

alter table public.uxz_preferences enable row level security;

create policy "Users manage own preferences"
  on public.uxz_preferences
  for all
  to authenticated
  using (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  )
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  );

-- 6. Synced Editor & Translation History per approved user
create table if not exists public.uxz_history (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  source_text text not null,
  refined_text text not null,
  source_lang text not null,
  target_lang text,
  task text default 'rewrite',
  mode text not null,
  style text not null,
  model text not null,
  changes jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists uxz_history_user_created_idx
  on public.uxz_history (user_id, created_at desc);

alter table public.uxz_history enable row level security;

create policy "Users manage own history"
  on public.uxz_history
  for all
  to authenticated
  using (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  )
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  );

-- 7. Synced Multi-Turn Chat Sessions per approved user
create table if not exists public.uxz_chats (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  system_prompt text,
  apply_preferences boolean not null default true,
  temperature real not null default 0.6,
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists uxz_chats_user_updated_idx
  on public.uxz_chats (user_id, updated_at desc);

alter table public.uxz_chats enable row level security;

create policy "Users manage own chats"
  on public.uxz_chats
  for all
  to authenticated
  using (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  )
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.uxz_profiles p where p.id = auth.uid() and p.approved = true)
  );
