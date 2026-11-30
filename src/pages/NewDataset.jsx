import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import TopBar from '../components/TopBar.jsx'
import MiniPreview from '../components/MiniPreview.jsx'
import {
  checkFile,
  guessMapping,
  MAX_ROWS,
  parseFile,
  ParseError,
  profileColumns,
  validateMapping,
} from '../lib/parse.js'
import { createDataset } from '../lib/datasets.js'
import { makeSampleFile, SAMPLE_MAPPING, SAMPLE_NAME } from '../lib/sample.js'
import { makePreview } from '../lib/preview.js'

const EMPTY_MAPPING = { mode: 'xy', x: '', y: '', value: '', label: '', category: '' }

export default function NewDataset() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [stage, setStage] = useState('pick') // pick | parsing | map | saving
  const [error, setError] = useState('')
  const [file, setFile] = useState(null)
  const [parsed, setParsed] = useState(null) // { rows, fileType, columns }
  const [mapping, setMapping] = useState(EMPTY_MAPPING)
  const [name, setName] = useState('')

  const handleFile = useCallback(async (f, preset) => {
    setError('')
    try {
      checkFile(f)
    } catch (e) {
      setError(e.message)
      return
    }
    setStage('parsing')
    try {
      const { rows, fileType } = await parseFile(f)
      const columns = profileColumns(rows)
      if (!columns.some((c) => c.type === 'number'))
        throw new ParseError('No numeric columns were found, so there is nothing to plot. Check the file has numbers for X and Y.')
      setFile(f)
      setParsed({ rows, fileType, columns })
      setMapping(preset?.mapping || guessMapping(columns))
      setName(preset?.name || f.name.replace(/\.(csv|tsv|txt|json|geojson)$/i, ''))
      setStage('map')
    } catch (e) {
      setError(e instanceof ParseError ? e.message : `Could not read this file: ${e.message}`)
      setStage('pick')
    }
  }, [])

  const loadSample = useCallback(
    () => handleFile(makeSampleFile(), { mapping: SAMPLE_MAPPING, name: SAMPLE_NAME }),
    [handleFile],
  )

  const sampleLoaded = useRef(false)
  useEffect(() => {
    if (params.get('sample') === '1' && !sampleLoaded.current) {
      sampleLoaded.current = true
      setParams({}, { replace: true })
      loadSample()
    }
  }, [params, setParams, loadSample])

  const reset = () => {
    setStage('pick')
    setParsed(null)
    setFile(null)
    setError('')
    setMapping(EMPTY_MAPPING)
  }

  const problem = parsed ? validateMapping(mapping, parsed.columns) : null

  const save = async () => {
    if (problem) return setError(problem)
    setStage('saving')
    setError('')
    try {
      const ds = await createDataset({
        file,
        name: name.trim().slice(0, 120) || 'Untitled dataset',
        fileType: parsed.fileType,
        rowCount: parsed.rows.length,
        columns: parsed.columns.map(({ name, type }) => ({ name, type })),
        mapping,
        preview: makePreview(parsed.rows, mapping),
      })
      navigate(`/app/d/${ds.id}`)
    } catch (e) {
      setError(e.message)
      setStage('map')
    }
  }

  return (
    <div className="page">
      <TopBar>
        <Link to="/app" className="btn ghost">
          Your datasets
        </Link>
      </TopBar>
      <main className="container">
        {(stage === 'pick' || stage === 'parsing') && (
          <>
            <div className="page-head">
              <div>
                <h1>New dataset</h1>
                <p className="muted">
                  CSV or JSON, up to {MAX_ROWS.toLocaleString()} rows and 20 MB. Files are parsed in your browser
                  first, and only saved when you click Save.
                </p>
              </div>
            </div>
            <DropZone onFile={handleFile} busy={stage === 'parsing'} />
            {error && (
              <p className="alert error" role="alert">
                {error}
              </p>
            )}
            <div className="sample-cta card">
              <div>
                <h3>No file handy?</h3>
                <p className="muted">
                  Load a synthetic galaxy survey: 9,000 generated stars with positions, a region and a luminosity.
                </p>
              </div>
              <button className="btn" onClick={loadSample} disabled={stage === 'parsing'}>
                Load sample dataset
              </button>
            </div>
          </>
        )}

        {(stage === 'map' || stage === 'saving') && parsed && (
          <MappingStep
            parsed={parsed}
            file={file}
            mapping={mapping}
            setMapping={setMapping}
            name={name}
            setName={setName}
            problem={problem}
            error={error}
            saving={stage === 'saving'}
            onSave={save}
            onBack={reset}
          />
        )}
      </main>
    </div>
  )
}

function DropZone({ onFile, busy }) {
  const [over, setOver] = useState(false)
  const input = useRef(null)
  const take = (files) => {
    if (!files?.length) return
    onFile(files[0])
  }
  return (
    <div
      className={`dropzone ${over ? 'over' : ''} ${busy ? 'busy' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        take(e.dataTransfer.files)
      }}
      onClick={() => !busy && input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
    >
      <input
        ref={input}
        type="file"
        accept=".csv,.tsv,.txt,.json,.geojson,text/csv,application/json"
        hidden
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ''
        }}
      />
      {busy ? (
        <p>
          <strong>Reading your file…</strong>
        </p>
      ) : (
        <>
          <p>
            <strong>Drop a CSV or JSON file here</strong>
          </p>
          <p className="muted">or click to choose one</p>
        </>
      )}
    </div>
  )
}

function MappingStep({ parsed, file, mapping, setMapping, name, setName, problem, error, saving, onSave, onBack }) {
  const { rows, columns } = parsed
  const numeric = columns.filter((c) => c.type === 'number')
  const set = (k) => (e) => setMapping((m) => ({ ...m, [k]: e.target.value }))
  const geo = mapping.mode === 'geo'
  const previewMode = mapping.category ? 'category' : mapping.value ? 'value' : 'single'
  const sampleRows = useMemo(() => rows.slice(0, 8), [rows])
  const highlighted = new Set([mapping.x, mapping.y, mapping.value, mapping.label, mapping.category].filter(Boolean))

  const setMode = (mode) =>
    setMapping((m) => {
      if (mode === m.mode) return m
      const g = guessMapping(columns)
      if (mode === 'geo' && g.mode === 'geo') return { ...m, mode, x: g.x, y: g.y }
      return { ...m, mode }
    })

  const colOptions = (list, optional) => (
    <>
      {optional && <option value="">None</option>}
      {!optional && <option value="">Choose a column…</option>}
      {list.map((c) => (
        <option key={c.name} value={c.name}>
          {c.name}
          {c.type === 'number' ? ', number' : `, text with ${c.distinct >= 1000 ? '1,000+' : c.distinct} distinct values`}
        </option>
      ))}
    </>
  )

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Map your columns</h1>
          <p className="muted">
            {file.name} has {rows.length.toLocaleString()} rows and {columns.length} columns. Choose which ones
            position, colour and label each point.
          </p>
        </div>
        <button className="btn outline" onClick={onBack} disabled={saving}>
          Choose another file
        </button>
      </div>

      <div className="map-grid">
        <section className="card stack">
          <label className="field">
            <span>Dataset name</span>
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label>

          <div className="field">
            <span>Position</span>
            <div className="segmented" role="radiogroup">
              <button role="radio" aria-checked={!geo} className={!geo ? 'on' : ''} onClick={() => setMode('xy')}>
                X / Y
              </button>
              <button role="radio" aria-checked={geo} className={geo ? 'on' : ''} onClick={() => setMode('geo')}>
                Latitude / Longitude
              </button>
            </div>
          </div>

          <div className="two-col">
            <label className="field">
              <span>{geo ? 'Longitude' : 'X'} *</span>
              <select value={mapping.x} onChange={set('x')}>
                {colOptions(numeric)}
              </select>
            </label>
            <label className="field">
              <span>{geo ? 'Latitude' : 'Y'} *</span>
              <select value={mapping.y} onChange={set('y')}>
                {colOptions(numeric)}
              </select>
            </label>
          </div>

          <label className="field">
            <span>Value <small className="muted">optional: sequential colour and the range filter</small></span>
            <select value={mapping.value} onChange={set('value')}>
              {colOptions(numeric, true)}
            </select>
          </label>
          <label className="field">
            <span>Category <small className="muted">optional: colours and the legend; top 8 get their own colour</small></span>
            <select value={mapping.category} onChange={set('category')}>
              {colOptions(columns, true)}
            </select>
          </label>
          <label className="field">
            <span>Label <small className="muted">optional: the title of each tooltip</small></span>
            <select value={mapping.label} onChange={set('label')}>
              {colOptions(columns, true)}
            </select>
          </label>

          {(error || problem) && (
            <p className={`alert ${error ? 'error' : 'info'}`} role={error ? 'alert' : 'status'}>
              {error || problem}
            </p>
          )}
          <button className="btn primary block" onClick={onSave} disabled={!!problem || saving}>
            {saving ? 'Saving…' : 'Save and open'}
          </button>
        </section>

        <section className="card preview-card">
          <h3>Live preview</h3>
          <MiniPreview rows={rows} mapping={mapping} colorMode={previewMode} />
        </section>
      </div>

      <section className="card sample-table">
        <h3>First rows</h3>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.name} className={highlighted.has(c.name) ? 'hl' : ''}>
                    {c.name}
                    <small>{c.type}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sampleRows.map((r, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.name} className={`${c.type === 'number' ? 'num' : ''} ${highlighted.has(c.name) ? 'hl' : ''}`}>
                      {r[c.name] === null || r[c.name] === undefined ? '' : String(r[c.name])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
