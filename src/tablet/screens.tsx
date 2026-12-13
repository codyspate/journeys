import { useState } from 'react'
import type { AirframeRecord, Settings } from '../shared/airframe'
import type { LegBrief } from '../shared/brief'
import { airMinutes, type LogbookFlight } from '../shared/logbook'
import { Card, deg, Empty, feet, num, Picker, Row, Scroll, Stat, Stats, Switch } from './ui'

/** The tablet's pages. Each shows values to read at a glance; none explains itself in sentences. */

export interface TabletFlight {
  flight: LogbookFlight
  from: string | null
  to: string | null
}

const hm = (minutes: number) => {
  const total = Math.round(minutes)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')}`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (ms: number) => {
  const at = new Date(ms)
  return `${MONTHS[at.getMonth()]} ${at.getDate()}, ${at.getFullYear()}`
}

export function LogbookPage({ flights }: { flights: TabletFlight[] | null }) {
  if (!flights) return <Scroll>{<Empty>Getting your logbook.</Empty>}</Scroll>
  const done = flights.filter(({ flight }) => flight.status !== 'in-progress')
  const minutes = done.reduce((sum, { flight }) => sum + (airMinutes(flight) ?? 0), 0)
  return (
    <Scroll>
      <Card>
        <Stats>
          <Stat label="Latest flights" value={String(done.length)} />
          <Stat label="Time in the air" value={hm(minutes)} />
          <Stat label="Distance" value={num(done.reduce((sum, { flight }) => sum + flight.distanceNm, 0))} unit="nm" />
        </Stats>
      </Card>
      <Card title="Flights">
        {done.length === 0 ? (
          <Empty>No flights logged yet.</Empty>
        ) : (
          <div className="t-list">
            {done.map(({ flight, from, to }) => {
              const air = airMinutes(flight)
              const touchdown = flight.landings.length ? flight.landings[flight.landings.length - 1].touchdownFpm : null
              return (
                <div key={flight.id} className="t-item">
                  <div className="t-item-main">
                    <strong>
                      {from ?? 'In the air'} to {to ?? 'not landed'}
                    </strong>
                    <span>
                      {day(flight.startedAt)}
                      {flight.aircraft ? `, ${flight.aircraft.title}` : ''}
                    </span>
                  </div>
                  <div className="t-item-side">
                    <strong>{air === null ? 'No takeoff' : hm(air)}</strong>
                    <span>
                      {Math.round(flight.distanceNm)} nm
                      {touchdown !== null ? `, landed at ${Math.round(Math.abs(touchdown))} fpm` : ''}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </Scroll>
  )
}

export function HangarPage({ airframes, loadedKey }: { airframes: AirframeRecord[] | null; loadedKey: string | null }) {
  if (!airframes) return <Scroll>{<Empty>Getting your hangar.</Empty>}</Scroll>
  const fuel = (record: AirframeRecord) =>
    Object.keys(record.snapshot.values).reduce(
      (sum, id) => (id.startsWith('fuel.') && id !== 'fuel.selector1' ? sum + (Number((record.snapshot.values as Record<string, unknown>)[id]) || 0) : sum),
      0
    )
  return (
    <Scroll>
      <Card title="Aircraft" aside={String(airframes.length)}>
        {airframes.length === 0 ? (
          <Empty>No aircraft yet.</Empty>
        ) : (
          <div className="t-list">
            {airframes.map((record) => (
              <div key={record.key} className={record.key === loadedKey ? 't-item on' : 't-item'}>
                <div className="t-item-main">
                  <strong>{record.nickname ?? record.snapshot.aircraft.title}</strong>
                  <span>{[record.snapshot.aircraft.atcId, record.snapshot.aircraft.livery].filter(Boolean).join(', ')}</span>
                </div>
                <div className="t-item-side">
                  <strong>{record.location ? record.location.ident : 'Away from an airport'}</strong>
                  <span>
                    {record.key === loadedKey ? 'Loaded now, ' : ''}
                    {Math.round(fuel(record))} gal
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </Scroll>
  )
}

const RULES: { title: string; note: string; rows: [string, string][] }[] = [
  {
    title: 'VFR cruising altitudes',
    note: 'United States, more than 3,000 ft above the ground, by magnetic course',
    rows: [
      ['000° to 179°', 'Odd thousands plus 500: 3,500, 5,500, 7,500'],
      ['180° to 359°', 'Even thousands plus 500: 4,500, 6,500, 8,500']
    ]
  },
  {
    title: 'IFR cruising altitudes',
    note: 'United States, below 18,000 ft, by magnetic course',
    rows: [
      ['000° to 179°', 'Odd thousands: 3,000, 5,000, 7,000'],
      ['180° to 359°', 'Even thousands: 4,000, 6,000, 8,000']
    ]
  }
]

export function RulesPage({ brief }: { brief: LegBrief | null }) {
  return (
    <Scroll>
      {brief && (
        <Card title="This flight">
          <Stats>
            <Stat label="Course" value={deg(brief.cruise.courseDeg)} unit={brief.cruise.magnetic ? 'mag' : 'true'} />
            <Stat label="VFR altitudes" value={brief.cruise.eastbound ? 'Odd+500' : 'Even+500'} />
            <Stat label="Planned cruise" value={num(brief.cruise.plannedFt)} unit="ft" />
          </Stats>
        </Card>
      )}
      {RULES.map((rule) => (
        <Card key={rule.title} title={rule.title}>
          <p className="t-sub">{rule.note}</p>
          {rule.rows.map(([label, value]) => (
            <Row key={label} label={label} value={value} />
          ))}
        </Card>
      ))}
    </Scroll>
  )
}

export function SettingsPage({ settings, onChange, facts }: { settings: Settings | null; onChange: (changes: Partial<Settings>) => void; facts: [string, string][] }) {
  return (
    <Scroll>
      {settings ? (
        <>
          <Card title="Descent">
            <Switch
              label={`Pause the sim ${settings.descent.minutesBefore} min before top of descent`}
              on={settings.descent.pauseBeforeTod}
              onChange={(on) =>
                onChange({
                  descent: { ...settings.descent, pauseBeforeTod: on }
                })
              }
            />
            <Row label="Descent angle" value={`${settings.descent.angleDeg}°`} />
            <Row label="Level off above the field" value={feet(settings.descent.arriveAboveFieldFt)} />
          </Card>
          <Card title="VATSIM">
            <Switch label="Show who is controlling on VATSIM" on={settings.vatsim === true} onChange={(on) => onChange({ vatsim: on })} />
          </Card>
          <Card title="Weather">
            <Switch label="Real-world weather and winds" on={settings.weather !== false} onChange={(on) => onChange({ weather: on })} />
            <Row label="Airport reports" value="aviationweather.gov" />
            <Row label="Winds aloft" value="Weather data by Open-Meteo.com" />
            <Row label="Map terrain" value="Terrain Tiles (Mapzen, on AWS)" />
            <Row label="Map borders, water, roads" value="Made with Natural Earth" />
            <Row label="Airspace" value="openAIP (openaip.net), CC BY-NC" />
            <Row label="Radar" value="RainViewer" />
          </Card>
        </>
      ) : (
        <Empty>Getting your settings.</Empty>
      )}
      <Card title="This tablet">
        {facts.map(([label, value]) => (
          <Row key={label} label={label} value={value} />
        ))}
      </Card>
    </Scroll>
  )
}

type MorePart = 'hangar' | 'rules' | 'settings'

/** Everything that isn't needed for the flight at hand. */
export function MorePage({
  airframes,
  loadedKey,
  brief,
  settings,
  onChange,
  facts
}: {
  airframes: AirframeRecord[] | null
  loadedKey: string | null
  brief: LegBrief | null
  settings: Settings | null
  onChange: (changes: Partial<Settings>) => void
  facts: [string, string][]
}) {
  const [part, setPart] = useState<MorePart>('hangar')
  return (
    <Picker
      items={[
        { key: 'hangar', label: 'Hangar' },
        { key: 'rules', label: 'Flight rules' },
        { key: 'settings', label: 'Settings' }
      ]}
      picked={part}
      onPick={setPart}
    >
      {part === 'hangar' ? (
        <HangarPage airframes={airframes} loadedKey={loadedKey} />
      ) : part === 'rules' ? (
        <RulesPage brief={brief} />
      ) : (
        <SettingsPage settings={settings} onChange={onChange} facts={facts} />
      )}
    </Picker>
  )
}
