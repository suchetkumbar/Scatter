# Scatter

Upload your own data and explore it as an interactive particle cloud.

Drop in a CSV or JSON file, map its columns, and every row becomes a point in a
`THREE.Points` cloud. Sweep the cursor through it and nearby points are pushed
outward, then spring back with damping. Hover a point to read its row, filter by
value range or category, zoom and pan, and share a read-only link.

**Stack:** React 19 + Vite, three.js, Supabase (Auth, Postgres, Storage), PapaParse, deployed on Vercel.

---

## Features

| | |
|---|---|
| **Auth** | Email/password (with confirmation and password reset) and Google sign-in via Supabase Auth. `/app/*` routes are protected. |
| **Upload** | Drag-and-drop or pick a `.csv` / `.json` / `.geojson` file. It is parsed in the browser with PapaParse. Files over **20 MB** or **100,000 rows** are rejected with a clear message before anything is uploaded. |
| **Column mapping** | Detected columns (with types) and the first rows are shown. Pick X/Y **or** latitude/longitude, plus optional value, label and category. In the live preview, points glide to their new positions whenever a column changes, so you can see what each choice does. Sensible columns are pre-selected. |
| **Viewer** | One point per row in `THREE.Points`. Four arrangements of the same points: **Scatter** (X/Y or a map, with real axes or a lat/lng graticule), **Groups** (a sunflower cluster per category, area = count), **Distribution** (a dot histogram of the value, stacked by category) and **Ranked** (a grid sorted by value). Points travel between them on gentle arcs with a staggered, spring-like settle and motion trails, so each row can be followed. **Rendering:** points add up as light (hue-preserving tone map, auto-exposure, subtle bloom), so density reads as glow; zoomed out, dense data softens into a density field and resolves into crisp dots as you zoom in. **Exploring:** hold Shift for a magnifier; click a point to fly to it, with rings and lines to its six nearest neighbours and a card that follows it; lasso (`L`) to select points and see their stats, even across layouts; **3D** (`D`) lifts points by value with an orbitable camera, floor grid and height axis. Also: points condense into place on load, filters fade points to ghosts, colour changes crossfade, legend hover highlights a group, the camera flies along a smooth zoom path, axis ticks fade as you zoom, and the panel shows min/median/max. Keys `1`–`4`, `+` `-` `0`, `R`, `L`, `D`, `Esc`. Slow GPUs step down to flat rendering automatically; reduced-motion users get instant transitions. **Replay** (when a date, time or sequence column exists): points appear in that order as sparks, with play/pause and a scrubber showing the date and row count. |
| **Dashboard** | Your datasets, each with a thumbnail of its cloud (≈400 points stored in `datasets.preview` at upload), plus open, inline rename, delete (two-step confirm), and a share toggle that creates a read-only link. |
| **Security** | Row-level security on the table **and** the storage bucket. Owners can read and write only their own datasets. A shared dataset is readable, never writable, by anyone holding its link, and shared datasets cannot be listed or enumerated. |
| **Sample data** | “Load sample dataset” (dashboard, upload page, landing page) generates a 9,000-row synthetic galaxy survey, with a made-up discovery date so Replay has something to play, and runs it through the normal upload flow. |

## Quick start (local)

Requirements: Node 20.19+ (22+ recommended) and a Supabase project (the free tier is fine).

```bash
npm install
cp .env.example .env.local      # then fill in the two values, see step 2 below
npm run dev                     # http://localhost:5173
npm test                        # unit tests for parsing, limits, mapping and the sample
npm run build                   # production build into dist/
```

## Supabase setup

### 1. Create the schema, bucket and policies

> **Upgrading an existing project?** Run the same SQL again. It is idempotent and adds the
> `preview` column (dashboard thumbnails) to an existing `datasets` table.


Open your project → **SQL Editor** → New query, paste the SQL at the
[bottom of this README](#sql-tables-storage-and-rls) (the same file lives at
`supabase/migrations/0001_scatter.sql`), and run it. It is idempotent, so running it
twice is safe. It creates:

- the `public.datasets` table and a trigger that mints and clears share tokens,
- the private `datasets` Storage bucket (20 MB file limit),
- all RLS policies for the table and for `storage.objects`.

If you use the Supabase CLI instead: `supabase link --project-ref <ref>` then `supabase db push`.

### 2. Environment variables

**Project Settings → API Keys** (or **Connect**). Put these in `.env.local`:

```
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   # or the legacy anon key
```

Only the publishable (anon) key belongs in the browser. Never use the
service-role or secret key here; all access control is done by RLS.

### 3. Auth URLs

**Authentication → URL Configuration**

- **Site URL:** your production URL, e.g. `https://scatter.vercel.app` (use `http://localhost:5173` while developing).
- **Redirect URLs:** add each of these
  - `http://localhost:5173/**`
  - `https://<your-production-domain>/**`
  - `https://*-<your-vercel-team-slug>.vercel.app/**` (optional, so preview deployments can sign in)

### 4. Email/password

**Authentication → Sign In / Providers → Email** is on by default. With “Confirm
email” on, new users get a confirmation link that returns them to `/app`.
Password-reset links land on `/reset-password`.

### 5. Google sign-in

1. In [Google Cloud Console](https://console.cloud.google.com/) → **APIs & Services → Credentials**, create an **OAuth client ID** of type *Web application*.
2. **Authorised JavaScript origins:** `http://localhost:5173` and your production URL.
3. **Authorised redirect URI:** `https://<project-ref>.supabase.co/auth/v1/callback`
4. Copy the client ID and secret into Supabase → **Authentication → Sign In / Providers → Google**, and enable it.

## Deploying to Vercel

The repo is ready to import. `vercel.json` sets the Vite framework and the SPA rewrite, so deep links like `/s/<token>` work.

1. On Vercel, choose **Add New → Project** and import this GitHub repository. The framework preset is detected as **Vite** (build `npm run build`, output `dist`).
2. Under **Environment Variables**, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for Production (and Preview if you want previews to work).
3. Deploy. Then add the production URL to Supabase **Site URL / Redirect URLs** (step 3) and to the Google OAuth client's origins (step 5).

`VITE_` variables are baked in at build time, so redeploy after changing them.
With the CLI instead: `vercel link`, `vercel env add VITE_SUPABASE_URL`, `vercel env add VITE_SUPABASE_PUBLISHABLE_KEY`, then `vercel --prod`.

## How sharing and security work

```
owner (authenticated)              share-link visitor (anon)
        │                                     │
        │ RLS: auth.uid() = owner_id          │ header  x-share-token: <uuid>
        ▼                                     ▼
  public.datasets ───────────────── policy: is_shared AND share_token = header
        │                                     │ (SELECT only, nothing else)
        ▼                                     ▼
  storage.objects  (bucket "datasets", private)
    owners: first folder = auth.uid()   anon: object reads only (no listing),
                                              only while private.is_shared_file(path)
```

- **Files** are stored at `<owner_id>/<dataset_id>.<csv|json>`. Owner policies on `storage.objects` check that the first path segment equals `auth.uid()`, and a table constraint makes the same check, so a row can't point at someone else's file.
- **Share tokens** are random UUIDs minted **by the database trigger** when `is_shared` turns on, and cleared when it turns off. Clients can't choose or keep a token, and turning sharing off and on again gives a new link and kills the old one.
- **Share links** use a session-less Supabase client (always the `anon` role; both share policies apply to `anon` only) that sends the token in an `x-share-token` header. The RLS policy compares it with `current_setting('request.headers')`, so a visitor sees exactly one row, and only with the right token. Anonymous users get column-level `SELECT` on non-sensitive columns only (no `owner_id`).
- **Shared files** are readable through a policy limited by `storage.allow_any_operation(...)` to object downloads, so the bucket can't be listed. `private.is_shared_file(path)` (a narrow `SECURITY DEFINER` check, kept in a schema the Data API doesn't expose, so it isn't an RPC endpoint) confirms the file belongs to a currently shared dataset.
- **Owners can't transfer ownership or re-point a file.** The trigger pins `owner_id`, `file_path` and `created_at` on update.

> **Note:** `storage.allow_any_operation` is part of current Supabase Storage. If your
> project's SQL editor reports that the function doesn't exist, your Storage version is
> older: upgrade it under **Project Settings → Infrastructure**. Don't drop that clause,
> because without it anonymous users could list shared files.

## Project structure

```
src/
  App.jsx                 routes (/, /login, /reset-password, /s/:token, /app, /app/new, /app/d/:id)
  auth/AuthProvider.jsx   session context + <ProtectedRoute>
  lib/
    supabase.js           app client + share-link client (x-share-token header)
    parse.js              CSV/JSON/GeoJSON parsing, 20 MB / 100k-row limits, column profiling, mapping guess
    points.js             rows + mapping → typed arrays; colour palettes and scales
    datasets.js           CRUD, storage upload/download, sharing
    sample.js             deterministic synthetic galaxy dataset
    layouts.js            the four arrangements (pure, unit-tested)
    sequence.js           detects date/sequence columns and builds the Replay order
    preview.js            the small point sketch stored for dashboard thumbnails
  viz/
    CloudRenderer.js      three.js renderer: staggered GPU morphs, crossfades, spring physics, picking, eased camera
    axes.js               2D overlay: axes, graticule, group labels, histogram and rank axes
    layoutWorker.js       runs layout maths off the main thread
    layoutClient.js       worker client with main-thread fallback
    ReplayBar.jsx         play/pause/scrub controls for Replay
    ParticleCloud.jsx     React wrapper
    Explorer.jsx          viewer UI: legend, range filter, tooltip, controls
  pages/                  Landing, Login, ResetPassword, Dashboard, NewDataset, Viewer, SharedView
supabase/migrations/0001_scatter.sql
supabase/tests/                   RLS test suite (plain Postgres + Supabase stand-ins)
tests/parse.test.js
```

### Notes on the particle physics

Each point has an offset and a velocity, stored in a float texture with one texel per point.
Every frame, a GPGPU pass (`GPUComputationRenderer`) integrates a damped spring:
`a = −k·offset − c·velocity + push`. The push points away from the cursor and fades with
distance. The vertex shader samples that texture and moves each point by its offset.
The push scales with cursor speed, so a sweep scatters points while a resting cursor
lets them settle, which keeps hovering for tooltips easy. The repulsion radius is set in
screen pixels, so it feels the same at every zoom level. Users can switch the effect off,
and it starts off when the OS asks for reduced motion.

---

## Testing the security rules

`supabase/tests/` contains an RLS test suite that runs the real migration against
plain PostgreSQL (15+), with small stand-ins for Supabase's `auth` / `storage`
schemas and API roles. It checks, as an owner, another user and an anonymous
link holder, that:

- owners can only create rows and files under their own id, and can't set or keep share tokens, transfer ownership, or re-point files,
- other users can't read, change, delete or list another user's rows or files,
- a share link exposes exactly one row (without `owner_id`), read-only, plus its file, and never a bucket listing,
- turning sharing off kills both the row and the file access for the old link, and re-sharing mints a new token,
- the 100,000-row limit is also enforced by the database.

```bash
createdb scatter_rls_test
psql -d scatter_rls_test -v ON_ERROR_STOP=1 -f supabase/tests/00_supabase_stubs.sql
psql -d scatter_rls_test -v ON_ERROR_STOP=1 -f supabase/migrations/0001_scatter.sql
psql -d scatter_rls_test -f supabase/tests/10_rls_test.sql     # prints PASS lines, ends with ALL RLS TESTS PASSED
dropdb scatter_rls_test
```

Use a throwaway database: the stubs create the `anon`, `authenticated` and `service_role` roles.

## Troubleshooting

- **"Scatter is not configured yet"**: the two `VITE_SUPABASE_*` variables are missing. Set them and restart `npm run dev`, or redeploy on Vercel.
- **Google sign-in returns to the wrong place or errors with `redirect_to` not allowed**: add the exact origin to Supabase **Redirect URLs** (see step 3).
- **A share link says "no longer shared"**: the owner turned sharing off, or turned it off and on again, which issues a new link.
- **Upload fails with a policy error**: the SQL hasn't been run in this project, or the bucket isn't named `datasets`.

## SQL: tables, storage and RLS

Identical to `supabase/migrations/0001_scatter.sql`.

```sql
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
```
