import { useEffect, useRef, useState } from 'react'
import MapView, { LEVEL_COLORS, LEVEL_NAMES, fmtEta } from './MapView'
import './App.css'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'

const LOAD_STEPS = [
  'Finding your places',
  'Building three route options',
  'Fetching weather at every checkpoint',
  'Scoring risk and ranking the routes',
]

function toLocalInput(d) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultDeparture() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return toLocalInput(d)
}

// Original logo mark, drawn in code: a winding route with a start and
// end point, and a small sun for the weather side of the app. Flat ink
// and rust on paper, like a stamp on the manual's cover. The same
// artwork ships as the favicon (public/favicon.svg).
function LogoMark() {
  return (
    <svg
      className="brand-logo"
      viewBox="0 0 48 48"
      role="img"
      aria-labelledby="logo-title logo-desc"
      focusable="false"
    >
      <title id="logo-title">Weather Aware Truck Routing logo</title>
      <desc id="logo-desc">
        A winding route between two points under a small sun, drawn flat
        in ink and rust on paper.
      </desc>
      <rect x="2" y="2" width="44" height="44" rx="7" fill="#F2F0EB" stroke="#1C1A15" strokeWidth="2.5" />
      <g stroke="#B06025" strokeWidth="2.2" strokeLinecap="round">
        <line x1="14" y1="5.5" x2="14" y2="8.5" />
        <line x1="14" y1="19.5" x2="14" y2="22.5" />
        <line x1="5.5" y1="14" x2="8.5" y2="14" />
        <line x1="19.5" y1="14" x2="22.5" y2="14" />
        <line x1="8" y1="8" x2="10.2" y2="10.2" />
        <line x1="17.8" y1="17.8" x2="20" y2="20" />
        <line x1="20" y1="8" x2="17.8" y2="10.2" />
        <line x1="10.2" y1="17.8" x2="8" y2="20" />
      </g>
      <circle cx="14" cy="14" r="3.8" fill="#B06025" />
      <path
        d="M12 38 C 20 38, 22 30, 28 27 C 33 24.5, 35 21, 37 16"
        fill="none"
        stroke="#1C1A15"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <circle cx="12" cy="38" r="3.4" fill="#F2F0EB" stroke="#1C1A15" strokeWidth="2.2" />
      <circle cx="37" cy="16" r="3.4" fill="#F2F0EB" stroke="#1C1A15" strokeWidth="2.2" />
    </svg>
  )
}

// Location field with place suggestions from OpenStreetMap Nominatim,
// called directly from the browser (no key). Typing is debounced and
// stale requests are cancelled, so it stays well inside Nominatim's
// usage policy. Picking a suggestion fills plain "City, State" text,
// which is what the backend geocoder already accepts; free typing
// still works exactly as before.
function suggestionLabel(item) {
  const a = item.address || {}
  const place =
    a.city || a.town || a.village || a.hamlet || a.suburb || a.county ||
    item.name || (item.display_name || '').split(',')[0]
  const state = a.state || ''
  const label = state && place !== state ? `${place}, ${state}` : place
  const detail = [a.county && a.county !== place ? a.county : '', state]
    .filter(Boolean)
    .join(', ')
  return { place, label, detail }
}

function LocationInput({ id, label, value, onChange }) {
  const [suggestions, setSuggestions] = useState([])
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('idle') // idle | loading | empty | error
  const [active, setActive] = useState(-1)
  const typedRef = useRef(false)
  const abortRef = useRef(null)

  useEffect(() => {
    if (!typedRef.current) return
    const q = value.trim()
    if (q.length < 3) return
    const timer = setTimeout(async () => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const url =
          'https://nominatim.openstreetmap.org/search?format=jsonv2' +
          `&limit=6&countrycodes=us&addressdetails=1&q=${encodeURIComponent(q)}`
        const resp = await fetch(url, { signal: controller.signal })
        if (!resp.ok) throw new Error('suggestions failed')
        const data = await resp.json()
        const seen = new Set()
        const items = []
        for (const item of data) {
          const s = suggestionLabel(item)
          if (!s.label || seen.has(s.label)) continue
          seen.add(s.label)
          items.push({ ...s, key: item.place_id })
        }
        setSuggestions(items)
        setActive(items.length ? 0 : -1)
        setStatus(items.length ? 'idle' : 'empty')
        setOpen(true)
      } catch (err) {
        if (err.name === 'AbortError') return
        setSuggestions([])
        setActive(-1)
        setStatus('error')
        setOpen(true)
      }
    }, 450)
    return () => clearTimeout(timer)
  }, [value])

  function pick(item) {
    typedRef.current = false
    abortRef.current?.abort()
    onChange(item.label)
    setSuggestions([])
    setOpen(false)
    setStatus('idle')
    setActive(-1)
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      setOpen(false)
      return
    }
    if (!open || !suggestions.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => (a + 1) % suggestions.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => (a - 1 + suggestions.length) % suggestions.length)
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault()
      pick(suggestions[active])
    }
  }

  const showList = open && (status !== 'idle' || suggestions.length > 0)

  return (
    <label htmlFor={id}>
      {label}
      <div className="loc-field">
        <input
          id={id}
          value={value}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={`${id}-suggestions`}
          aria-activedescendant={
            showList && active >= 0 ? `${id}-option-${active}` : undefined
          }
          onChange={(e) => {
            typedRef.current = true
            if (e.target.value.trim().length < 3) {
              setSuggestions([])
              setOpen(false)
              setStatus('idle')
              setActive(-1)
            } else {
              setStatus('loading')
              setOpen(true)
            }
            onChange(e.target.value)
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setOpen(false)}
          required
        />
        {showList && (
          <ul className="dd-list" id={`${id}-suggestions`} role="listbox">
            {status === 'loading' && (
              <li className="dd-note" aria-live="polite">Looking up places...</li>
            )}
            {status === 'empty' && (
              <li className="dd-note">No matching places. Check the spelling, or add the state.</li>
            )}
            {status === 'error' && (
              <li className="dd-note">Suggestions unavailable. You can still type the place.</li>
            )}
            {status === 'idle' &&
              suggestions.map((item, i) => (
                <li
                  key={item.key}
                  id={`${id}-option-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`dd-option ${i === active ? 'active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation()
                    pick(item)
                  }}
                  onMouseEnter={() => setActive(i)}
                >
                  <span className="dd-place">{item.label}</span>
                  {item.detail && item.detail !== item.label && (
                    <span className="dd-detail">{item.detail}</span>
                  )}
                </li>
              ))}
          </ul>
        )}
      </div>
    </label>
  )
}

// Custom dropdown replacing the native select, whose macOS popup
// clashes with the printed-manual design. Shares the dd-* list
// styling with the location suggestions, so every dropdown in the
// form looks and behaves the same: cream sheet, ink rule, tan
// highlight, rust check on the chosen option.
function CustomSelect({ id, label, value, options, onChange }) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(() =>
    Math.max(0, options.findIndex((o) => o.value === value))
  )
  const wrapRef = useRef(null)
  const current = options.find((o) => o.value === value) || options[0]

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  function toggle() {
    if (!open) {
      setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    }
    setOpen((o) => !o)
  }

  function pick(option) {
    onChange(option.value)
    setOpen(false)
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      setOpen(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const dir = e.key === 'ArrowDown' ? 1 : -1
      if (!open) {
        setActive(Math.max(0, options.findIndex((o) => o.value === value)))
        setOpen(true)
      } else {
        setActive((a) => (a + dir + options.length) % options.length)
      }
    } else if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault()
      pick(options[active])
    }
  }

  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="loc-field" ref={wrapRef}>
        <button
          type="button"
          id={id}
          className="dd-btn"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={`${id}-options`}
          aria-activedescendant={open ? `${id}-option-${active}` : undefined}
          onClick={toggle}
          onKeyDown={onKeyDown}
        >
          <span>{current.label}</span>
          <svg
            className={`dd-chevron ${open ? 'open' : ''}`}
            viewBox="0 0 12 12"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M2.5 4.5 L6 8 L9.5 4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        {open && (
          <ul className="dd-list" id={`${id}-options`} role="listbox">
            {options.map((option, i) => (
              <li
                key={option.value}
                id={`${id}-option-${i}`}
                role="option"
                aria-selected={option.value === value}
                className={`dd-option dd-option-row ${i === active ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation()
                  pick(option)
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="dd-place">{option.label}</span>
                {option.value === value && (
                  <span className="dd-check" aria-hidden="true">&#10003;</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// Custom date and time picker replacing the native datetime-local
// input, whose macOS popup clashes with the design. The value stays
// the exact "YYYY-MM-DDTHH:MM" local string the native input
// produced, so the search payload is unchanged. Calendar and time
// lists share the dd-* dropdown styling with the rest of the form.
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const DAY_NAMES = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

function parseLocal(value) {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? new Date() : d
}

function formatDeparture(value) {
  const d = parseLocal(value)
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]
  const mon = MONTH_NAMES[d.getMonth()].slice(0, 3)
  const h24 = d.getHours()
  const ampm = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${day}, ${mon} ${d.getDate()}, ${d.getFullYear()}, ${h12}:${min} ${ampm}`
}

function MiniSelect({ label, value, options, onChange }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])
  return (
    <div className="dt-mini" ref={wrapRef}>
      <span className="dt-mini-label">{label}</span>
      <button
        type="button"
        className="dd-btn dt-mini-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
        }}
      >
        <span>{value}</span>
        <svg className={`dd-chevron ${open ? 'open' : ''}`} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d="M2.5 4.5 L6 8 L9.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul className="dd-list dt-mini-list" role="listbox" aria-label={label}>
          {options.map((option) => (
            <li
              key={option}
              role="option"
              aria-selected={option === value}
              className={`dd-option dd-option-row ${option === value ? 'active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation()
                onChange(option)
                setOpen(false)
              }}
            >
              <span className="dd-place">{option}</span>
              {option === value && <span className="dd-check" aria-hidden="true">&#10003;</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DateTimeInput({ id, label, value, onChange }) {
  const [open, setOpen] = useState(false)
  const selected = parseLocal(value)
  const [viewYear, setViewYear] = useState(selected.getFullYear())
  const [viewMonth, setViewMonth] = useState(selected.getMonth())
  const wrapRef = useRef(null)
  const gridRef = useRef(null)
  const [today] = useState(() => new Date())

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  function toggle() {
    if (!open) {
      const d = parseLocal(value)
      setViewYear(d.getFullYear())
      setViewMonth(d.getMonth())
    }
    setOpen((o) => !o)
  }

  function emit(d) {
    onChange(toLocalInput(d))
  }

  function pickDay(year, month, day) {
    const d = parseLocal(value)
    d.setFullYear(year, month, day)
    emit(d)
    setViewYear(year)
    setViewMonth(month)
  }

  function moveMonth(dir) {
    const d = new Date(viewYear, viewMonth + dir, 1)
    setViewYear(d.getFullYear())
    setViewMonth(d.getMonth())
  }

  const h24 = selected.getHours()
  const ampm = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  const minute = selected.getMinutes()

  function setHour(h) {
    const d = parseLocal(value)
    d.setHours(ampm === 'PM' ? (h % 12) + 12 : h % 12)
    emit(d)
  }
  function setMinute(m) {
    const d = parseLocal(value)
    d.setMinutes(m)
    emit(d)
  }
  function setAmpm(next) {
    if (next === ampm) return
    const d = parseLocal(value)
    d.setHours(next === 'PM' ? h24 + 12 : h24 - 12)
    emit(d)
  }

  const firstOfMonth = new Date(viewYear, viewMonth, 1)
  const startOffset = firstOfMonth.getDay()
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const daysInPrev = new Date(viewYear, viewMonth, 0).getDate()
  const cells = []
  for (let i = 0; i < 42; i++) {
    const dayNum = i - startOffset + 1
    let cellDate
    let inMonth = true
    if (dayNum < 1) {
      cellDate = new Date(viewYear, viewMonth - 1, daysInPrev + dayNum)
      inMonth = false
    } else if (dayNum > daysInMonth) {
      cellDate = new Date(viewYear, viewMonth + 1, dayNum - daysInMonth)
      inMonth = false
    } else {
      cellDate = new Date(viewYear, viewMonth, dayNum)
    }
    cells.push({ date: cellDate, inMonth })
  }

  function onGridKeyDown(e) {
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (!(e.key in moves)) return
    e.preventDefault()
    const buttons = gridRef.current?.querySelectorAll('.dt-day')
    if (!buttons) return
    const idx = Array.from(buttons).indexOf(document.activeElement)
    const next = Math.min(41, Math.max(0, (idx < 0 ? 0 : idx) + moves[e.key]))
    buttons[next]?.focus()
  }

  const minuteOptions = Array.from(
    new Set([...Array.from({ length: 12 }, (_, i) => i * 5), minute])
  ).sort((a, b) => a - b)

  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="loc-field" ref={wrapRef}>
        <button
          type="button"
          id={id}
          className="dd-btn"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
          }}
        >
          <span>{formatDeparture(value)}</span>
          <svg className="dt-cal-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <rect x="1.5" y="3" width="13" height="11.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <line x1="1.5" y1="6.5" x2="14.5" y2="6.5" stroke="currentColor" strokeWidth="1.6" />
            <line x1="5" y1="1.5" x2="5" y2="4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <line x1="11" y1="1.5" x2="11" y2="4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        {open && (
          <div className="dd-list dt-pop" role="dialog" aria-label="Choose departure date and time">
            <div className="dt-head">
              <button type="button" className="dt-nav" aria-label="Previous month" onClick={() => moveMonth(-1)}>
                <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                  <path d="M8 2 L4 6 L8 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <span className="dt-month">{MONTH_NAMES[viewMonth]} {viewYear}</span>
              <button type="button" className="dt-nav" aria-label="Next month" onClick={() => moveMonth(1)}>
                <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                  <path d="M4 2 L8 6 L4 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
            <div className="dt-weekdays" aria-hidden="true">
              {DAY_NAMES.map((d) => (
                <span key={d}>{d}</span>
              ))}
            </div>
            <div className="dt-grid" ref={gridRef} onKeyDown={onGridKeyDown}>
              {cells.map(({ date, inMonth }) => {
                const isSelected =
                  date.getFullYear() === selected.getFullYear() &&
                  date.getMonth() === selected.getMonth() &&
                  date.getDate() === selected.getDate()
                const isToday =
                  date.getFullYear() === today.getFullYear() &&
                  date.getMonth() === today.getMonth() &&
                  date.getDate() === today.getDate()
                return (
                  <button
                    key={date.toISOString()}
                    type="button"
                    className={`dt-day ${inMonth ? '' : 'outside'} ${isSelected ? 'selected' : ''} ${isToday ? 'today' : ''}`}
                    aria-label={formatDeparture(toLocalInput(date))}
                    aria-pressed={isSelected}
                    onClick={() => pickDay(date.getFullYear(), date.getMonth(), date.getDate())}
                  >
                    {date.getDate()}
                  </button>
                )
              })}
            </div>
            <div className="dt-time">
              <MiniSelect
                label="Hour"
                value={String(h12)}
                options={Array.from({ length: 12 }, (_, i) => String(i + 1))}
                onChange={(v) => setHour(Number(v))}
              />
              <MiniSelect
                label="Minute"
                value={String(minute).padStart(2, '0')}
                options={minuteOptions.map((m) => String(m).padStart(2, '0'))}
                onChange={(v) => setMinute(Number(v))}
              />
              <MiniSelect
                label="AM/PM"
                value={ampm}
                options={['AM', 'PM']}
                onChange={setAmpm}
              />
            </div>
            <button type="button" className="dt-done" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function ResultSummary({ result }) {
  const rec = result.routes.find((r) => r.recommended) || result.routes[0]
  // The facts line below already states miles and hours, so the
  // reason keeps only the comparison against the next best route.
  const reason = (result.recommendation_reason || '')
    .replace(/^Recommended because it has/, 'It has')
    .replace(/, with a trip time of .*$/, '.')
  return (
    <section className="panel summary" aria-label="Safest route summary">
      <span className="verdict-stamp">Verdict</span>
      <h2>Safest choice: Route {rec.rank}</h2>
      <p className="summary-main">
        Take Route {rec.rank}. {reason}
      </p>
      <p className="summary-facts">
        {rec.distance_miles} miles, about {rec.duration_hours} hours of
        driving. Worst weather anywhere on this route:{' '}
        <strong>{LEVEL_NAMES[rec.worst_level]}</strong>.
      </p>
    </section>
  )
}

function NoTravelBanner({ result }) {
  const hits = []
  result.routes.forEach((route) => {
    const bad = route.checkpoints.filter((c) => c.risk_level === 4)
    if (!bad.length) return
    const worst = bad.reduce((a, b) => (b.wind_mph > a.wind_mph ? b : a))
    hits.push({ route, worst, count: bad.length })
  })
  if (!hits.length) return null
  return (
    <div className="no-travel-banner" role="alert">
      <strong>No Travel conditions found</strong>
      {hits.map(({ route, worst, count }) => (
        <div key={route.rank}>
          Route {route.rank}: {count} checkpoint{count === 1 ? '' : 's'} rated
          No Travel. Worst at {worst.miles_from_start} miles from the start,
          wind {worst.wind_mph} mph, ETA {fmtEta(worst.eta)}. Do not run
          this route at this departure time.
        </div>
      ))}
    </div>
  )
}

function ComparisonTable({ result }) {
  const rows = [
    ['Distance (miles)', (r) => r.distance_miles],
    ['Duration (hours)', (r) => r.duration_hours],
    ['No Travel miles', (r) => r.no_travel_miles],
    ['Severe miles', (r) => r.severe_miles],
    ['High miles', (r) => r.high_miles],
    ['Average risk (0 to 4)', (r) => r.avg_risk],
    ['Worst checkpoint', (r) => LEVEL_NAMES[r.worst_level]],
  ]
  return (
    <section className="panel compare">
      <h2>Routes side by side</h2>
      <p className="note">
        Ranking order: fewest No Travel miles, then fewest Severe miles,
        then fewest High miles, then lowest average risk, then shortest
        travel time.
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th></th>
              {result.routes.map((r) => (
                <th key={r.rank} className={r.recommended ? 'rec-col' : ''}>
                  Route {r.rank}
                  {r.recommended ? ' (recommended)' : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, get]) => (
              <tr key={label}>
                <td className="row-label">{label}</td>
                {result.routes.map((r) => (
                  <td key={r.rank} className={r.recommended ? 'rec-col' : ''}>
                    {get(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function RiskLegend() {
  const rows = [
    ['Wind (mph)', 'under 25', '25 to 34', '35 to 44', '45 to 54', '55 and over'],
    ['Rain (in/hr)', 'under 0.10', '0.10 to 0.25', '0.25 to 0.50', '0.50 to 1.00', 'over 1.00'],
    ['Snow (in/hr)', 'under 0.5', '0.5 to 1.0', '1.0 to 2.0', '2.0 to 3.0', 'over 3.0'],
  ]
  return (
    <section className="panel risk-legend">
      <h2>How risk is scored</h2>
      <p className="note">
        A checkpoint takes the worst of its three scores. Load rules then
        apply: wind 45 to 54 mph with a load over 30,000 lb is No Travel,
        and wind 35 to 44 mph with a load over 40,000 lb is Severe.
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th></th>
              {LEVEL_NAMES.map((name, i) => (
                <th key={name}>
                  <span className="dot" style={{ background: LEVEL_COLORS[i] }} /> {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, ...cells]) => (
              <tr key={label}>
                <td className="row-label">{label}</td>
                {cells.map((c, i) => (
                  <td key={i}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function LoadingState({ step, waking }) {
  return (
    <div className="loading-state" aria-live="polite">
      {waking && (
        <p className="wake-note">
          Waking the server. The free tier can take up to a minute on the
          first search, then it answers in a few seconds.
        </p>
      )}
      <div className="load-steps">
        {LOAD_STEPS.map((label, i) => (
          <div key={label} className={`load-step ${i < step ? 'done' : ''} ${i === step ? 'active' : ''}`}>
            <span className="load-dot" />
            {label}
          </div>
        ))}
      </div>
      <div className="load-bar"><span style={{ width: `${((step + 1) / LOAD_STEPS.length) * 100}%` }} /></div>
      <div className="skeleton-card" />
      <div className="skeleton-card short" />
    </div>
  )
}

export default function App() {
  const [origin, setOrigin] = useState('Denver, Colorado')
  const [destination, setDestination] = useState('Kansas City, Missouri')
  const [departure, setDeparture] = useState(defaultDeparture)
  const [load, setLoad] = useState(35000)
  const [spacing, setSpacing] = useState(25)
  const [loading, setLoading] = useState(false)
  const [loadStep, setLoadStep] = useState(0)
  const [waking, setWaking] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(0)
  const [heatHour, setHeatHour] = useState(0)
  const [showHeat, setShowHeat] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [lastSearch, setLastSearch] = useState(null)

  // The hosted API runs on a free tier that sleeps when idle. Ping it
  // as soon as the page loads so it is already waking while the driver
  // fills the form. The routes endpoint only accepts POST, so this GET
  // gets a 405; the result is ignored either way.
  useEffect(() => {
    fetch(`${API_URL}/api/routes/`).catch(() => {})
  }, [])

  useEffect(() => {
    if (!loading) return
    const id = setInterval(() => setLoadStep((s) => Math.min(s + 1, LOAD_STEPS.length - 1)), 1900)
    // A search still running after a few seconds is almost certainly
    // waiting on the free server to wake. Say so instead of leaving
    // the driver staring at steps that are not moving.
    const wakeId = setTimeout(() => setWaking(true), 6000)
    return () => {
      clearInterval(id)
      clearTimeout(wakeId)
    }
  }, [loading])

  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => {
      setHeatHour((h) => {
        if (h >= 48) {
          setPlaying(false)
          return 48
        }
        return h + 1
      })
    }, 420)
    return () => clearInterval(id)
  }, [playing])

  async function runSearch(params) {
    setLastSearch(params)
    setLoadStep(0)
    setWaking(false)
    setLoading(true)
    setError('')
    setPlaying(false)
    const body = JSON.stringify({
      origin: params.o,
      destination: params.d,
      departure: new Date(params.dep).toISOString(),
      load_weight_lb: Number(params.lb),
      spacing_miles: Number(params.sp),
    })
    // A cold free-tier server can drop the first connection while it
    // wakes, which surfaces here as a network failure rather than an
    // HTTP error. Retry those a few times with a short pause; the
    // first attempt is what wakes the server. A real HTTP error with
    // a JSON message is final and shown as it is.
    const pauses = [3000, 5000, 8000]
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const resp = await fetch(`${API_URL}/api/routes/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          })
          const data = await resp.json().catch(() => null)
          if (!resp.ok) {
            const err = new Error(
              (data && data.error) || 'Something went wrong.'
            )
            err.final = Boolean(data && data.error)
            throw err
          }
          setResult(data)
          setSelected(0)
          setHeatHour(0)
          return
        } catch (err) {
          if (err.final || attempt >= pauses.length) throw err
          setWaking(true)
          await new Promise((resolve) => setTimeout(resolve, pauses[attempt]))
        }
      }
    } catch (err) {
      setError(
        err.final
          ? err.message
          : 'Could not reach the server after a few tries. It may ' +
              'still be waking up. Please try again in a moment.'
      )
    } finally {
      setLoading(false)
      setWaking(false)
    }
  }

  function onSubmit(e) {
    e.preventDefault()
    runSearch({ o: origin, d: destination, dep: departure, lb: load, sp: spacing })
  }

  function runSample() {
    const dep = defaultDeparture()
    setOrigin('Denver, Colorado')
    setDestination('Kansas City, Missouri')
    setDeparture(dep)
    setLoad(40000)
    setSpacing(25)
    runSearch({ o: 'Denver, Colorado', d: 'Kansas City, Missouri', dep, lb: 40000, sp: 25 })
  }

  // Corridor risk for each forecast hour, taken from the heatmap grid
  // of the recommended route: the worst point on the corridor at that
  // hour. Drives the colour of each block in the hour strip.
  const corridorLevels = result
    ? Array.from({ length: 49 }, (_, h) =>
        result.heatmap.points.reduce(
          (worst, p) => Math.max(worst, p.levels[h] ?? 0),
          0
        )
      )
    : []

  function shiftDeparture(hours) {
    const d = new Date(departure)
    d.setHours(d.getHours() + hours)
    const dep = toLocalInput(d)
    setDeparture(dep)
    runSearch({ o: origin, d: destination, dep, lb: load, sp: spacing })
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <header className="brand">
          <LogoMark />
          <div>
            <h1>Weather Aware Truck Routing</h1>
            <p>Three routes, weather at every checkpoint, one clear call.</p>
          </div>
        </header>

        <form className="trip-form panel" onSubmit={onSubmit}>
          <h2 className="step-head">Step 1: Where and when</h2>
          <LocationInput id="origin" label="Starting place" value={origin} onChange={setOrigin} />
          <LocationInput id="destination" label="Destination" value={destination} onChange={setDestination} />
          <DateTimeInput id="departure" label="Leaving at" value={departure} onChange={setDeparture} />

          <h2 className="step-head">Step 2: Your load</h2>
          <div className="form-row">
            <label htmlFor="load">
              Load weight (lb)
              <input
                id="load"
                type="number"
                min="0"
                step="1000"
                value={load}
                onChange={(e) => setLoad(e.target.value)}
                required
              />
            </label>
            <CustomSelect
              id="spacing"
              label="Check every"
              value={Number(spacing)}
              onChange={setSpacing}
              options={[
                { value: 10, label: '10 miles' },
                { value: 25, label: '25 miles' },
                { value: 50, label: '50 miles' },
              ]}
            />
          </div>
          <p className="form-note">
            Heavier loads get stricter wind limits, so the same weather can
            score worse with a full trailer.
          </p>

          <h2 className="step-head">Step 3: Get the answer</h2>
          <button type="submit" className="primary-btn" disabled={loading}>
            {loading ? 'Checking routes and weather...' : 'Find safest route'}
          </button>
          <button type="button" className="ghost-btn" onClick={runSample} disabled={loading}>
            Try a sample route
          </button>
        </form>

        {error && (
          <div className="error" role="alert">
            <strong>That search did not work.</strong>
            <span>{error}</span>
            {lastSearch && (
              <button type="button" onClick={() => runSearch(lastSearch)} disabled={loading}>
                Try again
              </button>
            )}
          </div>
        )}

        {loading && <LoadingState step={loadStep} waking={waking} />}

        {!result && !loading && !error && (
          <div className="empty-state">
            <h2>No trip checked yet</h2>
            <p>
              Fill in the three steps, or press Try a sample route, and you
              get three routes side by side, the weather risk on each one,
              and one clear answer on which to take.
            </p>
          </div>
        )}

        {result && !loading && (
          <div className="results">
            <ResultSummary result={result} />
            <NoTravelBanner result={result} />

            <div className="shift-bar panel">
              <span>Leaving later can change the answer. Re-run departing:</span>
              <div className="shift-btns">
                <button type="button" onClick={() => shiftDeparture(2)} disabled={loading}>+2 hours</button>
                <button type="button" onClick={() => shiftDeparture(6)} disabled={loading}>+6 hours</button>
              </div>
            </div>

            <section className="cards">
              {result.routes.map((route, i) => (
                <article
                  key={route.rank}
                  className={`card ${route.recommended ? 'card-rec' : ''} ${selected === i ? 'card-sel' : ''}`}
                  style={{ animationDelay: `${i * 90}ms` }}
                >
                  <h2>
                    Route {route.rank}
                    {route.recommended && <span className="badge">Recommended</span>}
                  </h2>
                  <p className="big">
                    {route.distance_miles} miles, about {route.duration_hours} hours
                  </p>
                  <p className="strip-label">
                    Weather at each checkpoint, start to finish. Worst:{' '}
                    {LEVEL_NAMES[route.worst_level]}.
                  </p>
                  <div className="risk-strip" aria-hidden="true">
                    {route.checkpoints.map((cp, j) => (
                      <span key={j} style={{ background: LEVEL_COLORS[cp.risk_level] }} />
                    ))}
                  </div>
                  <table>
                    <tbody>
                      <tr><td>No Travel miles</td><td>{route.no_travel_miles}</td></tr>
                      <tr><td>Severe miles</td><td>{route.severe_miles}</td></tr>
                      <tr><td>High miles</td><td>{route.high_miles}</td></tr>
                      <tr><td>Moderate miles</td><td>{route.moderate_miles}</td></tr>
                      <tr><td>Low miles</td><td>{route.low_miles}</td></tr>
                      <tr><td>Average risk (0 to 4)</td><td>{route.avg_risk}</td></tr>
                      <tr><td>Worst checkpoint</td><td>{LEVEL_NAMES[route.worst_level]}</td></tr>
                      <tr><td>Weather checkpoints</td><td>{route.checkpoints.length}</td></tr>
                    </tbody>
                  </table>
                  {route.recommended && <p className="reason">{result.recommendation_reason}</p>}
                  <button type="button" className="ghost-btn small" onClick={() => setSelected(i)}>
                    {selected === i ? 'Checkpoints shown on map' : 'Show checkpoints on map'}
                  </button>
                </article>
              ))}
            </section>

            <ComparisonTable result={result} />
            <RiskLegend />
          </div>
        )}

        <footer className="side-footer">
          Routes from OSRM, weather from Open-Meteo, place suggestions
          from OpenStreetMap Nominatim, map tiles from Esri and
          OpenStreetMap contributors. Risk scores follow the wind,
          rain, snow and load rules in the legend above.
        </footer>
      </aside>

      <main className="map-area">
        <MapView result={result} selectedRoute={selected} heatHour={heatHour} showHeat={showHeat} />
        <div className="map-legend">
          {LEVEL_NAMES.map((name, i) => (
            <span key={name} className="legend-item">
              <span className="dot" style={{ background: LEVEL_COLORS[i] }} />
              {name}
            </span>
          ))}
        </div>
        {!result && !loading && (
          <div className="map-hint">Run a search and the routes will draw in here.</div>
        )}
        {result && (
          <div className="scrubber">
            <div className="scrubber-top">
              <label className="heat-toggle">
                <input
                  type="checkbox"
                  checked={showHeat}
                  onChange={(e) => setShowHeat(e.target.checked)}
                />
                Corridor heatmap, recommended route
              </label>
              <span className="scrubber-hour">
                {heatHour === 0 ? 'Hour 0, at departure' : `Hour +${heatHour}`}
              </span>
            </div>
            {showHeat && (
              <div className="scrubber-row">
                <button
                  type="button"
                  className="play-btn"
                  onClick={() => {
                    if (heatHour >= 48) setHeatHour(0)
                    setPlaying((p) => !p)
                  }}
                  aria-label={playing ? 'Pause forecast animation' : 'Play forecast animation'}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <div className="hour-strip-wrap">
                  <div
                    className="hour-strip"
                    role="group"
                    aria-label="Forecast hours 0 to 48 after departure, one block per hour, coloured by corridor risk"
                  >
                    {corridorLevels.map((level, h) => (
                      <button
                        key={h}
                        type="button"
                        data-hour={h}
                        className={`hour-block ${h === heatHour ? 'active' : ''}`}
                        style={{ background: LEVEL_COLORS[level] }}
                        title={`Hour +${h}: corridor risk ${LEVEL_NAMES[level]}`}
                        aria-label={`Hour +${h}, corridor risk ${LEVEL_NAMES[level]}`}
                        aria-pressed={h === heatHour}
                        onClick={() => { setPlaying(false); setHeatHour(h) }}
                      />
                    ))}
                  </div>
                  <div className="hour-ticks" aria-hidden="true">
                    {[0, 6, 12, 18, 24, 30, 36, 42, 48].map((h) => (
                      <span key={h}>+{h}h</span>
                    ))}
                  </div>
                </div>
              </div>
            )}
            <p className="scrubber-note">
              The heatmap shows forecast risk along the corridor at one hour.
              Checkpoint risk uses the weather at the hour the truck actually
              arrives there.
            </p>
          </div>
        )}
      </main>
    </div>
  )
}
