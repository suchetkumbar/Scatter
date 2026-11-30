-- Scatter: datasets table, storage bucket, and row-level security.
-- Run this once in the Supabase SQL editor (or `supabase db push`).

-- ───────────────────────────── Table ─────────────────────────────
create table if not exists public.datasets (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  file_path    text not null unique,
  file_type    text not null check (file_type in ('csv', 'json')),
  row_count    integer not null check (row_count between 1 and 100000),
  size_bytes   bigint  not null check (size_bytes between 1 and 20971520),
  columns      jsonb   not null default '[]'::jsonb,
  mapping      jsonb   not null,
  preview      jsonb,  -- ≈400 sampled points for the dashboard thumbnail
  is_shared    boolean not null default false,
  share_token  uuid unique,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- A file must live under its owner's folder: "<owner_id>/<anything>"
  constraint datasets_path_in_owner_folder check (split_part(file_path, '/', 1) = owner_id::text),
  -- A shared dataset always has a token; an unshared one never does.
  constraint datasets_share_token_matches check ((is_shared and share_token is not null) or (not is_shared and share_token is null))
);

-- Installs created before thumbnails existed get the column added here.
alter table public.datasets add column if not exists preview jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'datasets_preview_small') then
    alter table public.datasets
      add constraint datasets_preview_small check (preview is null or octet_length(preview::text) <= 32768);
  end if;
end $$;

create index if not exists datasets_owner_created_idx on public.datasets (owner_id, created_at desc);

-- Keep updated_at fresh, and mint / clear the share token whenever sharing flips.
-- The token is generated here, in the database, so a client can never choose it.
create or replace function public.datasets_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.share_token := case when new.is_shared then gen_random_uuid() else null end;
  else
    new.owner_id   := old.owner_id;     -- ownership cannot be transferred
    new.file_path  := old.file_path;    -- nor can the file be re-pointed
    new.created_at := old.created_at;
    if new.is_shared and not old.is_shared then
      new.share_token := gen_random_uuid();          -- fresh link every time sharing turns on
    elsif not new.is_shared then
      new.share_token := null;                       -- turning sharing off kills the old link
    else
      new.share_token := old.share_token;            -- token itself is never client-editable
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists datasets_before_write on public.datasets;
create trigger datasets_before_write
  before insert or update on public.datasets
  for each row execute function public.datasets_before_write();

-- ───────────────────────────── Grants ─────────────────────────────
revoke all on table public.datasets from anon, authenticated;
grant select, insert, update, delete on table public.datasets to authenticated;
-- Anonymous share-link viewers get only the columns the viewer needs (no owner_id, no sizes).
grant select (id, name, file_type, row_count, columns, mapping, file_path, is_shared, share_token, created_at)
  on table public.datasets to anon;

-- ───────────────────────────── RLS: datasets ─────────────────────────────
alter table public.datasets enable row level security;

drop policy if exists "owners read their datasets"   on public.datasets;
drop policy if exists "owners insert their datasets" on public.datasets;
drop policy if exists "owners update their datasets" on public.datasets;
drop policy if exists "owners delete their datasets" on public.datasets;
drop policy if exists "share link reads a shared dataset" on public.datasets;

create policy "owners read their datasets"
  on public.datasets for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "owners insert their datasets"
  on public.datasets for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "owners update their datasets"
  on public.datasets for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "owners delete their datasets"
  on public.datasets for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- Read-only access through a share link. The link's token travels in the
-- `x-share-token` request header; only the one row whose token matches is
-- visible, so shared datasets cannot be listed or guessed. There is no
-- insert/update/delete policy for this path, so it is read-only.
-- Share links always use a session-less client, so this applies to `anon` only.
create policy "share link reads a shared dataset"
  on public.datasets for select to anon
  using (
    is_shared
    and share_token is not null
    -- (select current_setting(...)) is evaluated once per query, not per row.
    -- nullif: an unset/reset setting reads as '' and ''::json would raise.
    and share_token::text = (nullif((select current_setting('request.headers', true)), '')::json ->> 'x-share-token')
  );

-- ───────────────────────────── Storage ─────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('datasets', 'datasets', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

-- Used by the storage policy below. SECURITY DEFINER so it can see the
-- datasets row without the share header (Storage does not forward it).
-- It reveals only whether one exact, unguessable path is currently shared.
-- It lives in a schema the Data API does not expose, so it is not an RPC endpoint.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon;
drop function if exists public.is_shared_file(text);

create or replace function private.is_shared_file(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.datasets d
    where d.file_path = p_path and d.is_shared
  );
$$;
revoke all on function private.is_shared_file(text) from public;
grant execute on function private.is_shared_file(text) to anon;

drop policy if exists "owners read their files"   on storage.objects;
drop policy if exists "owners upload their files" on storage.objects;
drop policy if exists "owners update their files" on storage.objects;
drop policy if exists "owners delete their files" on storage.objects;
drop policy if exists "share link reads a shared file" on storage.objects;

create policy "owners read their files"
  on storage.objects for select to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owners upload their files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owners update their files"
  on storage.objects for update to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owners delete their files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'datasets' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- A shared file can be downloaded by exact path, but the bucket can never be
-- listed through this policy: allow_any_operation limits it to object reads.
create policy "share link reads a shared file"
  on storage.objects for select to anon
  using (
    bucket_id = 'datasets'
    and storage.allow_any_operation(array['object.get_authenticated_info', 'object.get_authenticated'])
    and private.is_shared_file(name)
  );
