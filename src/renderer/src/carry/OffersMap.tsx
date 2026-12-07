import { type GeoJSONSource, Map as MapLibreMap, NavigationControl, Popup } from 'maplibre-gl'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { alongGreatCircle } from '../../../core/terrain'
import type { CarryView, OfferView, PartyView } from '../../../shared/carry'
import { formatMoney } from '../../../shared/money'
import { lookKey, MapStyleSwitch, shadeTerrain, styleUrl, useMapLook } from '../mapLook'
import { LABEL_FONT, OUTLINE } from '../mapSetup'

const OFFER = '#5598e7'
const WITH_YOU = '#5fd08a'
const NEXT_STOP = '#f2b544'
const HOVER_PX = 8
/** How many points a line across the map is drawn with. */
const ARC_POINTS = 48

type Point = { lat: number; lon: number }
type Kind = 'offer' | 'blocked' | 'party' | 'next'
interface Line {
  id: string
  kind: Kind
  to: Point
  ident: string
  label: string
  /** For the tip: what it is, in a line. */
  detail: string
}

/** The shortest way over the globe, kept in one piece where it crosses the date line. */
function arc(from: Point, to: Point): [number, number][] {
  const points = [from, ...alongGreatCircle(from, to, Math.max(5, distanceBetween(from, to) / ARC_POINTS)), to]
  let shift = 0
  return points.map((point, i) => {
    if (i > 0) {
      const jump = point.lon - points[i - 1].lon
      if (jump > 180) shift -= 360
      else if (jump < -180) shift += 360
    }
    return [point.lon + shift, point.lat]
  })
}

function distanceBetween(a: Point, b: Point): number {
  const rad = Math.PI / 180
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)))
}

function OffersMapView({
  here,
  nextStop,
  offers,
  parties,
  hot,
  onHover,
  onPick,
  card
}: {
  here: CarryView['here']
  nextStop: CarryView['nextStop']
  offers: OfferView[]
  /** Parties with the aircraft, already taken. */
  parties: PartyView[]
  /** The offer or party the pointer is on, in the list or on the map. */
  hot: string | null
  onHover: (id: string | null) => void
  onPick: (id: string) => void
  /** What to show in a card on the map for an offer that was clicked. null when there is nothing to show for it. */
  card: (id: string) => ReactNode | null
}) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const handlers = useRef({ onHover, onPick })
  handlers.current = { onHover, onPick }
  // The offer whose card is open on the map.
  const [picked, setPicked] = useState<string | null>(null)
  const pickedRef = useRef<string | null>(null)
  pickedRef.current = picked
  const popup = useRef<Popup | null>(null)
  const holder = useMemo(() => {
    const element = document.createElement('div')
    element.className = 'offer-card'
    return element
  }, [])
  // The card is never taller than the map it sits on: its text scrolls, and its button stays in view. On a small map
  // it is laid over the top of the map instead of hanging from the end of its line, where it wouldn't fit.
  const roomFor = (map: MapLibreMap) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer()
    const tight = height < 480 || width < 440
    map.getContainer().parentElement?.classList.toggle('tight', tight)
    holder.style.maxHeight = `${Math.max(140, height - (tight ? 18 : 64))}px`
  }
  // Puts everything drawn back in view. Called when what is drawn changes, and when the map changes size.
  const fit = useRef<() => void>(() => undefined)

  const lines = useMemo<Line[]>(() => {
    if (!here) return []
    const all: Line[] = []
    if (nextStop && nextStop.ident !== here.ident) {
      all.push({ id: 'next-stop', kind: 'next', to: nextStop, ident: nextStop.ident, label: nextStop.ident, detail: `The next stop of ${nextStop.journeyName}` })
    }
    for (const offer of offers) {
      if (!offer.toAt) continue
      const { job } = offer
      const what = job.passengers > 0 ? `${job.passengers} ${job.passengers === 1 ? 'passenger' : 'passengers'}` : `${Math.round(job.cargoLb).toLocaleString('en-US')} lb of cargo`
      all.push({
        id: job.id,
        kind: offer.blocked.length > 0 ? 'blocked' : 'offer',
        to: offer.toAt,
        ident: job.to,
        label: `${job.to} ${formatMoney(job.payCents)}`,
        detail: `${what}, ${Math.round(job.distanceNm).toLocaleString('en-US')} nm`
      })
    }
    for (const entry of parties) {
      if (!entry.toAt) continue
      all.push({ id: entry.party.id, kind: 'party', to: entry.toAt, ident: entry.party.job.to, label: entry.party.job.to, detail: 'With you, going here' })
    }
    return all
  }, [here, nextStop, offers, parties])
  const byId = useRef(new Map<string, Line>())
  byId.current = new Map(lines.map((line) => [line.id, line]))

  useEffect(() => {
    if (!container.current) return
    const map = new MapLibreMap({ container: container.current, style: styleUrl(), center: [-98, 39], zoom: 2, dragRotate: false, attributionControl: { compact: true } })
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    mapRef.current = map
    let styleArrived = false
    map.once('styledata', () => (styleArrived = true))
    map.on('error', (event) => {
      console.error('Map error:', event.error)
      if (!styleArrived) setFailed(true)
    })
    map.on('load', () => {
      shadeTerrain(map)
      const empty = { type: 'FeatureCollection' as const, features: [] }
      map.addSource('carry-lines', { type: 'geojson', data: empty })
      map.addSource('carry-ends', { type: 'geojson', data: empty })
      map.addSource('carry-here', { type: 'geojson', data: empty })
      const round = { 'line-cap': 'round', 'line-join': 'round' } as const
      const colour = ['match', ['get', 'kind'], 'party', WITH_YOU, 'next', NEXT_STOP, OFFER] as unknown as string
      map.addLayer({ id: 'carry-lines-casing', type: 'line', source: 'carry-lines', layout: round, paint: { 'line-width': 4, 'line-color': OUTLINE, 'line-opacity': 0.6 } })
      map.addLayer({
        id: 'carry-lines',
        type: 'line',
        source: 'carry-lines',
        layout: round,
        filter: ['!=', ['get', 'kind'], 'next'],
        paint: { 'line-width': 2, 'line-color': colour, 'line-opacity': ['match', ['get', 'kind'], 'blocked', 0.4, 0.9] }
      })
      map.addLayer({
        id: 'carry-lines-next',
        type: 'line',
        source: 'carry-lines',
        filter: ['==', ['get', 'kind'], 'next'],
        paint: { 'line-width': 2, 'line-color': NEXT_STOP, 'line-dasharray': [2, 2] }
      })
      map.addLayer({ id: 'carry-lines-hot', type: 'line', source: 'carry-lines', layout: round, filter: ['==', ['get', 'id'], ''], paint: { 'line-width': 4.5, 'line-color': '#ffffff' } })
      map.addLayer({
        id: 'carry-ends',
        type: 'circle',
        source: 'carry-ends',
        paint: { 'circle-radius': 5.5, 'circle-color': colour, 'circle-opacity': ['match', ['get', 'kind'], 'blocked', 0.5, 1], 'circle-stroke-width': 2, 'circle-stroke-color': OUTLINE }
      })
      map.addLayer({
        id: 'carry-labels',
        type: 'symbol',
        source: 'carry-ends',
        layout: { 'text-field': ['get', 'label'], 'text-font': LABEL_FONT, 'text-size': 12, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true },
        paint: { 'text-color': '#101827', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 }
      })
      map.addLayer({
        id: 'carry-here',
        type: 'circle',
        source: 'carry-here',
        paint: { 'circle-radius': 7, 'circle-color': '#ffffff', 'circle-stroke-width': 3, 'circle-stroke-color': OUTLINE }
      })
      map.addLayer({
        id: 'carry-here-label',
        type: 'symbol',
        source: 'carry-here',
        layout: { 'text-field': ['get', 'ident'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-offset': [0, -1.5], 'text-anchor': 'bottom', 'text-allow-overlap': true },
        paint: { 'text-color': '#101827', 'text-halo-color': '#ffffff', 'text-halo-width': 1.8 }
      })
      setReady(true)
    })

    const tip = new Popup({ closeButton: false, closeOnClick: false, maxWidth: '260px', offset: 12 })
    const lineAt = (x: number, y: number) => {
      // The mouse can move before the layers are added.
      if (!map.getLayer('carry-ends')) return null
      const box: [[number, number], [number, number]] = [
        [x - HOVER_PX, y - HOVER_PX],
        [x + HOVER_PX, y + HOVER_PX]
      ]
      const [hit] = [...map.queryRenderedFeatures(box, { layers: ['carry-ends'] }), ...map.queryRenderedFeatures(box, { layers: ['carry-lines', 'carry-lines-next'] })]
      return hit ? (byId.current.get(hit.properties.id as string) ?? null) : null
    }
    map.on('mousemove', ({ point, lngLat }) => {
      const found = lineAt(point.x, point.y)
      handlers.current.onHover(found && found.kind !== 'next' ? found.id : null)
      map.getCanvas().style.cursor = found && found.kind !== 'next' ? 'pointer' : ''
      // No tip over the line whose card is already open.
      if (!found || found.id === pickedRef.current) return void tip.remove()
      const root = document.createElement('div')
      const title = document.createElement('strong')
      title.textContent = found.label
      const detail = document.createElement('p')
      detail.textContent = found.detail
      root.append(title, detail)
      tip.setLngLat(lngLat).setDOMContent(root).addTo(map)
    })
    map.on('mouseout', () => {
      handlers.current.onHover(null)
      tip.remove()
    })
    map.on('click', ({ point }) => {
      const found = lineAt(point.x, point.y)
      if (!found || found.kind === 'next') return setPicked(null)
      tip.remove()
      handlers.current.onPick(found.id)
      setPicked(found.kind === 'party' ? null : found.id)
    })
    const card = new Popup({ closeButton: true, closeOnClick: false, maxWidth: '340px', offset: 14, className: 'offer-popup' })
    card.on('close', () => setPicked(null))
    popup.current = card

    const observer = new ResizeObserver(() => {
      map.resize()
      roomFor(map)
      fit.current()
    })
    observer.observe(container.current)
    return () => {
      observer.disconnect()
      tip.remove()
      card.remove()
      popup.current = null
      setReady(false)
      mapRef.current = null
      map.remove()
    }
  }, [])

  // The view is only moved when what is drawn changes, not on every refresh of the same list.
  const drawn = `${here?.ident ?? ''}|${lines.map((line) => `${line.id}:${line.kind}`).join(',')}`
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const properties = (line: Line) => ({ id: line.id, kind: line.kind, label: line.label, ident: line.ident })
    ;(map.getSource('carry-lines') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: here ? lines.map((line) => ({ type: 'Feature' as const, properties: properties(line), geometry: { type: 'LineString' as const, coordinates: arc(here, line.to) } })) : []
    })
    ;(map.getSource('carry-ends') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: here
        ? lines.map((line) => {
            // The end of the line as drawn, which may be a turn of the globe away from the airport's own longitude.
            const end = arc(here, line.to).at(-1)!
            return { type: 'Feature' as const, properties: properties(line), geometry: { type: 'Point' as const, coordinates: end } }
          })
        : []
    })
    ;(map.getSource('carry-here') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: here ? [{ type: 'Feature' as const, properties: { ident: here.ident }, geometry: { type: 'Point' as const, coordinates: [here.lon, here.lat] } }] : []
    })
    fit.current = () => {
      if (!here) return
      if (lines.length === 0) return void map.jumpTo({ center: [here.lon, here.lat], zoom: 6 })
      const ends = lines.map((line) => arc(here, line.to).at(-1)!)
      const lons = [here.lon, ...ends.map(([lon]) => lon)]
      const lats = [here.lat, ...ends.map(([, lat]) => lat)]
      // Less room is kept clear around the edge of a small map, so the padding never swallows it.
      const { clientWidth: width, clientHeight: height } = map.getContainer()
      const pad = (most: number, side: number) => Math.round(Math.min(most, side * 0.14))
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)]
        ],
        { padding: { top: pad(60, height), bottom: pad(70, height), left: pad(70, width), right: pad(120, width) }, maxZoom: 8, animate: false }
      )
    }
    fit.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    map.setFilter('carry-lines-hot', ['==', ['get', 'id'], hot ?? ''])
  }, [hot, ready])

  // The card sits at the end of its line, and goes when its offer does: taken, or no longer on the list.
  const content = picked ? card(picked) : null
  const pickedLine = lines.find((line) => line.id === picked)
  const showCard = Boolean(content && pickedLine && here)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !popup.current) return
    if (!showCard || !pickedLine || !here) {
      if (popup.current.isOpen()) popup.current.remove()
      if (picked) setPicked(null)
      return
    }
    roomFor(map)
    popup.current.setLngLat(arc(here, pickedLine.to).at(-1)!).setDOMContent(holder)
    if (!popup.current.isOpen()) popup.current.addTo(map)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, showCard, drawn, ready])

  if (failed) return <p className="muted side-text">The map couldn't load. Check your internet connection.</p>
  return (
    <div className="journey-map offers-map">
      <div ref={container} className="journey-map-canvas" role="region" aria-label="Map of where people and cargo here want to go" />
      <MapStyleSwitch />
      {showCard && createPortal(content, holder)}
      {!here && <p className="map-hint">Park at an airport and whoever is waiting there shows up here.</p>}
      {here && (
        <p className="map-key">
          <span className="key-dot" style={{ background: OFFER }} /> On offer
          {parties.length > 0 && (
            <>
              <span className="key-dot" style={{ background: WITH_YOU }} /> With you
            </>
          )}
          {nextStop && nextStop.ident !== here.ident && (
            <>
              <span className="key-dot" style={{ background: NEXT_STOP }} /> Your next stop
            </>
          )}
        </p>
      )}
    </div>
  )
}

/** Where everyone here wants to go, and where the parties with you are headed. Drawn afresh when the map style changes. */
export function OffersMap(props: Parameters<typeof OffersMapView>[0]) {
  const look = useMapLook()
  return <OffersMapView key={lookKey(look)} {...props} />
}
