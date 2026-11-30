import { supabase, createShareClient, BUCKET } from './supabase.js'
import { parseFile } from './parse.js'

const COLUMNS =
  'id, name, file_type, row_count, size_bytes, columns, mapping, preview, is_shared, share_token, created_at, updated_at'

function fail(error, fallback) {
  if (error) throw new Error(error.message || fallback)
}

export async function listDatasets() {
  const { data, error } = await supabase
    .from('datasets')
    .select(COLUMNS)
    .order('created_at', { ascending: false })
  fail(error, 'Could not load your datasets.')
  return data
}

export async function getDataset(id) {
  const { data, error } = await supabase
    .from('datasets')
    .select(COLUMNS + ', file_path')
    .eq('id', id)
    .maybeSingle()
  fail(error, 'Could not load this dataset.')
  if (!data) throw new Error('Dataset not found, or you do not have access to it.')
  return data
}

/** Uploads the original file, then records its metadata. Rolls the file back if the insert fails. */
export async function createDataset({ file, name, fileType, rowCount, columns, mapping, preview }) {
  const { data: auth } = await supabase.auth.getUser()
  const user = auth?.user
  if (!user) throw new Error('You are signed out. Sign in again to save.')

  const id = crypto.randomUUID()
  const path = `${user.id}/${id}.${fileType}`
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, file, {
    contentType: fileType === 'csv' ? 'text/csv' : 'application/json',
    upsert: false,
  })
  fail(upErr, 'Upload failed.')

  const { data, error } = await supabase
    .from('datasets')
    .insert({
      id,
      owner_id: user.id,
      name,
      file_path: path,
      file_type: fileType,
      row_count: rowCount,
      size_bytes: file.size,
      columns,
      mapping,
      preview: preview ?? null,
    })
    .select(COLUMNS)
    .single()
  if (error) {
    await supabase.storage.from(BUCKET).remove([path])
    fail(error, 'Could not save the dataset.')
  }
  return data
}

export async function renameDataset(id, name) {
  const { data, error } = await supabase
    .from('datasets')
    .update({ name })
    .eq('id', id)
    .select(COLUMNS)
    .single()
  fail(error, 'Rename failed.')
  return data
}

/** Turning sharing on mints a fresh token in the database; turning it off clears it. */
export async function setShared(id, isShared) {
  const { data, error } = await supabase
    .from('datasets')
    .update({ is_shared: isShared })
    .eq('id', id)
    .select(COLUMNS)
    .single()
  fail(error, 'Could not change sharing.')
  return data
}

export async function deleteDataset(ds) {
  const { data: row } = await supabase.from('datasets').select('file_path').eq('id', ds.id).single()
  const { error } = await supabase.from('datasets').delete().eq('id', ds.id)
  fail(error, 'Delete failed.')
  if (row?.file_path) await supabase.storage.from(BUCKET).remove([row.file_path])
}

export async function updateMapping(id, mapping) {
  const { error } = await supabase.from('datasets').update({ mapping }).eq('id', id)
  fail(error, 'Could not save the mapping.')
}

async function download(client, ds) {
  const { data: blob, error } = await client.storage.from(BUCKET).download(ds.file_path)
  fail(error, 'Could not download the file.')
  const { rows } = await parseFile(blob, ds.file_type)
  return rows
}

/** Loads an owned dataset: metadata + parsed rows. */
export async function loadOwnDataset(id) {
  const ds = await getDataset(id)
  const rows = await download(supabase, ds)
  return { ds, rows }
}

/** Loads a dataset through a share link, as the anonymous role. */
export async function loadSharedDataset(token) {
  if (!/^[0-9a-f-]{36}$/i.test(token)) throw new Error('This share link is not valid.')
  const client = createShareClient(token)
  const { data: ds, error } = await client
    .from('datasets')
    .select('id, name, file_type, row_count, mapping, columns, file_path, created_at')
    .eq('share_token', token)
    .maybeSingle()
  fail(error, 'Could not open this link.')
  if (!ds) throw new Error('This link is no longer shared, or it never existed.')
  const rows = await download(client, ds)
  return { ds, rows }
}

export const shareUrl = (token) => `${window.location.origin}/s/${token}`
