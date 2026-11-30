\set ON_ERROR_STOP on
create temp table t_ids (k text primary key, v text);
grant all on t_ids to anon, authenticated;

-- ---------- as user A ----------
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}', false);
do $$ declare r public.datasets; begin
  insert into public.datasets (id, owner_id, name, file_path, file_type, row_count, size_bytes, mapping, is_shared, share_token)
  values ('11111111-1111-1111-1111-111111111111', auth.uid(), 'A data', auth.uid()::text || '/1111.csv', 'csv', 10, 100, '{}', false, gen_random_uuid())
  returning * into r;
  assert r.share_token is null, 'client-supplied share_token must be discarded on insert';
  raise notice 'PASS owner inserts own dataset; client token ignored';
end $$;
do $$ begin
  begin
    insert into public.datasets (owner_id, name, file_path, file_type, row_count, size_bytes, mapping)
    values ('bbbbbbbb-0000-0000-0000-000000000002', 'spoof', 'bbbbbbbb-0000-0000-0000-000000000002/x.csv', 'csv', 1, 1, '{}');
    raise exception 'FAIL insert as another owner was allowed';
  exception when insufficient_privilege then raise notice 'PASS cannot insert a row owned by someone else'; end;
  begin
    insert into public.datasets (name, file_path, file_type, row_count, size_bytes, mapping)
    values ('bad path', 'bbbbbbbb-0000-0000-0000-000000000002/y.csv', 'csv', 1, 1, '{}');
    raise exception 'FAIL file path outside own folder was allowed';
  exception when check_violation then raise notice 'PASS file path must be in own folder'; end;
  begin
    insert into public.datasets (name, file_path, file_type, row_count, size_bytes, mapping)
    values ('too big', auth.uid()::text || '/z.csv', 'csv', 100001, 1, '{}');
    raise exception 'FAIL 100,001 rows accepted';
  exception when check_violation then raise notice 'PASS row_count > 100,000 rejected by DB'; end;
end $$;
do $$ declare r public.datasets; tok uuid; begin
  update public.datasets set is_shared = true where id = '11111111-1111-1111-1111-111111111111' returning * into r;
  assert r.share_token is not null, 'sharing must mint a token';
  tok := r.share_token;
  update public.datasets set share_token = '22222222-2222-2222-2222-222222222222',
         owner_id = 'bbbbbbbb-0000-0000-0000-000000000002',
         file_path = 'bbbbbbbb-0000-0000-0000-000000000002/steal.csv', name = 'renamed'
    where id = '11111111-1111-1111-1111-111111111111' returning * into r;
  assert r.share_token = tok, 'client must not set share_token';
  assert r.owner_id = auth.uid(), 'owner_id must be pinned';
  assert r.file_path like auth.uid()::text || '/%', 'file_path must be pinned';
  assert r.name = 'renamed', 'rename must work';
  insert into t_ids values ('tok', tok::text);
  raise notice 'PASS share mints token; token/owner/path not client-editable; rename works';
end $$;
insert into storage.objects (bucket_id, name) values ('datasets', 'aaaaaaaa-0000-0000-0000-000000000001/1111.csv');
do $$ begin
  begin
    insert into storage.objects (bucket_id, name) values ('datasets', 'bbbbbbbb-0000-0000-0000-000000000002/evil.csv');
    raise exception 'FAIL uploaded into another folder';
  exception when insufficient_privilege then raise notice 'PASS cannot upload into another user folder'; end;
end $$;

-- ---------- as user B ----------
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-0000-0000-000000000002","role":"authenticated"}', false);
do $$ declare n int; begin
  select count(*) into n from public.datasets; assert n = 0, 'B must not see rows of A';
  update public.datasets set name = 'hacked'; get diagnostics n = row_count; assert n = 0, 'B must not update A';
  delete from public.datasets; get diagnostics n = row_count; assert n = 0, 'B must not delete A';
  perform set_config('storage.operation', 'object.list', true);
  select count(*) into n from storage.objects; assert n = 0, 'B must not list files';
  perform set_config('storage.operation', 'object.delete', true);
  delete from storage.objects; get diagnostics n = row_count; assert n = 0, 'B must not delete file of A';
  raise notice 'PASS other user cannot read/update/delete rows of A, nor list or delete files of A';
end $$;

-- ---------- anonymous share-link visitor ----------
reset role;
select set_config('test.tok', (select v from t_ids where k = 'tok'), false);
set role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', false);
do $$ declare n int; begin
  perform set_config('request.headers', '{}', true);
  select count(*) into n from public.datasets; assert n = 0, 'anon without token sees nothing';
  perform set_config('request.headers', '{"x-share-token":"33333333-3333-3333-3333-333333333333"}', true);
  select count(*) into n from public.datasets; assert n = 0, 'anon with wrong token sees nothing';
  perform set_config('request.headers', '{"x-share-token":"not-a-uuid"}', true);
  select count(*) into n from public.datasets; assert n = 0, 'malformed token must not error';
  perform set_config('request.headers', json_build_object('x-share-token', current_setting('test.tok'))::text, true);
  select count(*) into n from public.datasets where share_token::text = current_setting('test.tok');
  assert n = 1, 'anon with token sees the row';
  begin
    perform owner_id from public.datasets;
    raise exception 'FAIL anon could read owner_id';
  exception when insufficient_privilege then null; end;
  begin
    update public.datasets set name = 'x';
    raise exception 'FAIL anon could update';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.datasets;
    raise exception 'FAIL anon could delete';
  exception when insufficient_privilege then null; end;
  perform set_config('storage.operation', 'object.get_authenticated', true);
  select count(*) into n from storage.objects where name = 'aaaaaaaa-0000-0000-0000-000000000001/1111.csv';
  assert n = 1, 'anon downloads shared file';
  perform set_config('storage.operation', 'object.list', true);
  select count(*) into n from storage.objects; assert n = 0, 'anon cannot list bucket';
  raise notice 'PASS share link: one row with right token, read-only, no owner_id, file downloadable, bucket not listable';
end $$;

-- ---------- owner turns sharing off ----------
reset role;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}', false);
do $$ declare r public.datasets; begin
  update public.datasets set is_shared = false returning * into r;
  assert r.share_token is null, 'unsharing must clear token';
  raise notice 'PASS unsharing clears the token';
end $$;
reset role;
set role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', false);
do $$ declare n int; begin
  perform set_config('request.headers', json_build_object('x-share-token', current_setting('test.tok'))::text, true);
  select count(*) into n from public.datasets; assert n = 0, 'old link must stop working';
  perform set_config('storage.operation', 'object.get_authenticated', true);
  select count(*) into n from storage.objects; assert n = 0, 'old link must not download file';
  raise notice 'PASS old link dead for both the row and the file after unsharing';
end $$;

-- ---------- owner re-shares: new token; owner deletes ----------
reset role;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}', false);
do $$ declare r public.datasets; n int; begin
  update public.datasets set is_shared = true returning * into r;
  assert r.share_token::text <> current_setting('test.tok'), 're-share must mint a new token';
  perform set_config('storage.operation', 'object.delete', true);
  delete from storage.objects; get diagnostics n = row_count; assert n = 1, 'owner deletes own file';
  delete from public.datasets; get diagnostics n = row_count; assert n = 1, 'owner deletes own row';
  raise notice 'PASS re-sharing mints a fresh token; owner can delete row and file';
end $$;
reset role;
\echo ALL RLS TESTS PASSED
