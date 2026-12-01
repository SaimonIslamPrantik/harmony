-- 1. Connected Google Drive accounts (metadata safe for owner UI)
create table if not exists public.drive_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  provider text default 'google',  -- 'google' or 'mega'
  label text not null,
  google_email text not null,      -- email or mega identifier
  root_folder_id text default 'root',
  storage_used_bytes bigint default 0,
  storage_limit_bytes bigint default 16106127360,
  extra_config jsonb default '{}'::jsonb,
  created_at timestamptz default now(),
  unique(user_id, google_email)
);

-- Ensure migration on existing tables
alter table public.drive_accounts add column if not exists provider text default 'google';
alter table public.drive_accounts add column if not exists extra_config jsonb default '{}'::jsonb;

-- 2. Refresh tokens & cached access tokens (NO client RLS = Edge Functions only)
create table if not exists public.drive_accounts_secrets (
  drive_account_id uuid primary key references public.drive_accounts(id) on delete cascade,
  refresh_token text not null,
  cached_access_token text,
  token_expires_at timestamptz
);

-- 3. Unified Track Index across ALL Google Drives (merged by collection folder name)
create table if not exists public.tracks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  drive_account_id uuid references public.drive_accounts(id) on delete cascade not null,
  drive_file_id text not null,
  collection text not null,        -- e.g. 'ENGLISH', 'BANGLA', 'HINDI', etc.
  subpath text default '',
  file_name text not null,
  mime_type text,
  size_bytes bigint default 0,
  md5_checksum text,
  title text not null,
  artist text default 'Unknown Artist',
  album text default 'Unknown Album',
  duration_sec real default 0,
  cover_data_url text,
  modified_time timestamptz,
  created_at timestamptz default now(),
  provider text default 'google',
  unique(drive_account_id, drive_file_id)
);

alter table public.tracks add column if not exists provider text default 'google';

create index if not exists idx_tracks_user_collection on public.tracks(user_id, collection);
create index if not exists idx_tracks_md5 on public.tracks(user_id, md5_checksum);

-- 4. Multi-Device Playback State ("Play on X Device")
create table if not exists public.playback_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active_device_id text,
  active_device_name text,
  current_track_id uuid references public.tracks(id) on delete set null,
  queue_track_ids jsonb default '[]'::jsonb,
  position_ms integer default 0,
  is_playing boolean default false,
  volume real default 1.0,
  updated_at timestamptz default now()
);

-- Enable Row Level Security
alter table public.drive_accounts enable row level security;
alter table public.drive_accounts_secrets enable row level security; -- Intentionally NO policies
alter table public.tracks enable row level security;
alter table public.playback_state enable row level security;

drop policy if exists "Owner access drive_accounts" on public.drive_accounts;
create policy "Owner access drive_accounts"
  on public.drive_accounts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Owner access tracks" on public.tracks;
create policy "Owner access tracks"
  on public.tracks for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Owner access playback_state" on public.playback_state;
create policy "Owner access playback_state"
  on public.playback_state for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Grant table privileges (RLS still restricts authenticated users to auth.uid() = user_id)
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on table public.drive_accounts to authenticated;
grant select, insert, update, delete on table public.tracks to authenticated;
grant select, insert, update, delete on table public.playback_state to authenticated;
revoke all on table public.drive_accounts_secrets from anon, authenticated;
grant all on table public.drive_accounts, public.drive_accounts_secrets, public.tracks, public.playback_state to service_role;

-- Enable Realtime on playback_state
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'playback_state'
  ) then
    alter publication supabase_realtime add table public.playback_state;
  end if;
end $$;

-- Refresh PostgREST schema cache immediately
notify pgrst, 'reload schema';
