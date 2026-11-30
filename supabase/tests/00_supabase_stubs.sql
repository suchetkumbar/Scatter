-- Minimal stand-ins for the parts of Supabase the migration relies on.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema storage;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text);
-- Same definition Supabase uses.
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
grant execute on function auth.uid() to anon, authenticated;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
-- The storage API sets the current operation; the stub reads it from a setting.
create function storage.allow_any_operation(ops text[]) returns boolean language sql stable as $$
  select coalesce(current_setting('storage.operation', true), '') = any(ops) $$;
grant execute on all functions in schema storage to anon, authenticated;
insert into auth.users values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@x.test'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@x.test');
