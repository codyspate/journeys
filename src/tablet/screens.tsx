import { type ReactNode, useState } from "react";
import type { AirframeRecord, LiveSim, Settings } from "../shared/airframe";
import type { Arrival, LegBrief, NavLogRow } from "../shared/brief";
import type { CabinReading } from "../shared/carry";
import type { DescentSettings, Journey, Leg } from "../shared/journey";
import { airMinutes, type LogbookFlight } from "../shared/logbook";
import { frequencyLabel, isVor, routeSegments } from "../shared/vorCourse";
import type { WeatherNear } from "../shared/weather";
import {
  descentAhead,
  nextCheckpoint,
  routeProgress,
} from "../renderer/src/flightProgress";
import { progressOf } from "../renderer/src/homeState";
import {
  currentSegment,
  guidance,
  pointLabel,
} from "../renderer/src/VorRouteList";
import { reportedAt, skyText, windText } from "../renderer/src/Weather";
import type { LegExtras } from "../shared/tabletMap";
import { type MapSource, MoveMap, Profile } from "./map";
import {
  Action,
  Card,
  clock,
  deg,
  Empty,
  feet,
  Meter,
  num,
  Picker,
  Row,
  Scroll,
  Stat,
  Stats,
  Switch,
} from "./ui";

/** SPIKE. The tablet's pages. Each shows values to read at a glance; none explains itself in sentences. */

export interface TabletFlight {
  flight: LogbookFlight;
  from: string | null;
  to: string | null;
}

const hm = (minutes: number) => {
  const total = Math.round(minutes);
  return total < 60
    ? `${total} min`
    : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")}`;
};
const place = (row: NavLogRow) =>
  row.ident
    ? `${row.ident}${row.frequency ? ` ${row.frequency}` : ""}`
    : row.name;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const day = (ms: number) => {
  const at = new Date(ms);
  return `${MONTHS[at.getMonth()]} ${at.getDate()}, ${at.getFullYear()}`;
};

export function LegTitle({ leg, sub }: { leg: Leg; sub: string }) {
  return (
    <div className="t-leg">
      <p className="t-leg-sub">{sub}</p>
      <h2>
        {leg.from.ident} <span className="t-to">to</span> {leg.to.ident}
      </h2>
      <p className="t-leg-names">
        {leg.from.name} to {leg.to.name}
      </p>
    </div>
  );
}

function Runways({ card }: { card: Arrival }) {
  if (card.runways.length === 0) return <Empty>No runways on record.</Empty>;
  return (
    <div className="t-list">
      {card.runways.map((runway) => {
        const likely =
          card.likely !== null && runway.ends.includes(card.likely);
        return (
          <div
            key={runway.ends.join("/")}
            className={likely ? "t-item on" : "t-item"}
          >
            <div className="t-item-main">
              <strong>{runway.ends.join(" / ")}</strong>
              <span>
                {feet(runway.lengthFt)},{" "}
                {runway.hardSurface ? "paved" : "unpaved"}
              </span>
            </div>
            {runway.windEnd !== null && runway.headwindKts !== null && (
              <div className="t-item-side">
                <strong>{runway.windEnd}</strong>
                <span>
                  {Math.round(Math.abs(runway.headwindKts))} kt{" "}
                  {runway.headwindKts >= 0 ? "head" : "tail"},{" "}
                  {Math.round(runway.crosswindKts ?? 0)} kt cross
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Report({ near, ident }: { near: WeatherNear; ident?: string }) {
  const { weather } = near;
  const other = near.distanceNm >= 0.5 && weather.ident !== ident;
  return (
    <>
      <Stats>
        <Stat
          label="Altimeter"
          value={
            weather.altimeterInHg === null
              ? "None"
              : weather.altimeterInHg.toFixed(2)
          }
          unit={weather.altimeterInHg === null ? undefined : "inHg"}
        />
        <Stat
          label="Altimeter"
          value={
            weather.altimeterHpa === null
              ? "None"
              : String(Math.round(weather.altimeterHpa))
          }
          unit={weather.altimeterHpa === null ? undefined : "hPa"}
        />
        {weather.category && (
          <Stat label="Conditions" value={weather.category} />
        )}
      </Stats>
      <Row label="Wind" value={windText(weather)} />
      <Row
        label="Visibility"
        value={
          weather.visibilitySm ? `${weather.visibilitySm} sm` : "Not reported"
        }
      />
      <Row label="Sky" value={skyText(weather)} />
      {weather.tempC !== null && (
        <Row
          label="Temperature"
          value={`${Math.round(weather.tempC)} C${weather.dewpointC !== null ? `, dew point ${Math.round(weather.dewpointC)} C` : ""}`}
        />
      )}
      <Row
        label="Reported"
        value={`${other ? `${weather.ident}, ${Math.round(near.distanceNm)} nm away, ` : ""}${reportedAt(weather)}`}
      />
    </>
  );
}

/** One value in the strip across the top of the map. */
function Readout({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit?: string;
}) {
  return (
    <div className="d-cell">
      <span className="d-label">{label}</span>
      <span className="d-value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </div>
  );
}

/**
 * The page to fly from: the numbers that matter across the top, the map, and below it either the leg from the side
 * or what is coming up next.
 */
export function MapPage({
  leg,
  live,
  brief,
  descent,
  onPause,
  here,
  onRefreshWeather,
  cabin,
  source,
  weather,
  extras,
  wide = false,
}: {
  leg: Leg | null;
  live: LiveSim;
  brief: LegBrief | null;
  descent: DescentSettings | null;
  onPause: (on: boolean) => void;
  here: WeatherNear | null;
  onRefreshWeather: () => void;
  cabin: CabinReading | null;
  source: MapSource;
  /** Real-world weather is on, so radar and winds can show. */
  weather: boolean;
  extras: LegExtras | null;
  /** A wide window: the map, the side view and the flight details all show at once. */
  wide?: boolean;
}) {
  const [pane, setPane] = useState<"profile" | "flight">("profile");
  const flying =
    live.connected && (live.onGround === false || live.flightId !== null);
  const progress =
    leg && flying && live.lat !== null && live.lon !== null
      ? routeProgress(leg, { lat: live.lat, lon: live.lon })
      : null;
  const gs = live.gsKts ?? 0;
  const next =
    brief && progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null;
  // Before takeoff the line shows the first waypoint, as planned.
  const upcoming =
    next ??
    (brief && !progress && brief.navLog.length
      ? { row: brief.navLog[0], index: 0, inNm: brief.navLog[0].totalNm }
      : null);
  const after =
    upcoming && brief ? (brief.navLog[upcoming.index + 1] ?? null) : null;
  const tod =
    progress && descent && live.altFt != null && brief?.arrival
      ? descentAhead(
          live.altFt,
          live.gsKts,
          progress.toGoNm,
          brief.arrival.elevationFt,
          descent,
        )
      : null;
  const descending =
    tod !== null && live.altFt != null && live.altFt > tod.levelOffFt + 200;
  const segments = leg?.vorRoute?.length ? routeSegments(leg) : [];
  const onSegment =
    leg && progress && segments.length
      ? currentSegment(leg, progress.alongNm)
      : null;
  const stretch = onSegment !== null ? segments[onSegment] : null;
  const station = stretch && isVor(stretch.to) ? stretch.to : null;
  const stationInNm =
    stretch && progress && onSegment !== null
      ? segments
          .slice(0, onSegment + 1)
          .reduce((sum, segment) => sum + segment.distanceNm, 0) -
        progress.alongNm
      : null;

  let readouts: ReactNode = null;
  if (progress && leg) {
    readouts = (
      <>
        <Readout
          label="Ground speed"
          value={String(Math.round(gs))}
          unit="kt"
        />
        <Readout
          label="Altitude"
          value={live.altFt == null ? "None" : num(live.altFt)}
          unit="ft"
        />
        <Readout
          label="Course"
          value={next ? deg(next.row.courseDeg) : "None"}
        />
        <Readout
          label="Distance (next)"
          value={next ? String(Math.round(next.inNm)) : "None"}
          unit={next ? "nm" : undefined}
        />
        <Readout
          label="Distance (dest)"
          value={String(Math.round(progress.toGoNm))}
          unit="nm"
        />
        <Readout
          label="Time (dest)"
          value={gs > 30 ? clock((progress.toGoNm / gs) * 60) : "None"}
        />
      </>
    );
  } else if (leg && brief) {
    readouts = (
      <>
        <Readout
          label="Distance"
          value={String(Math.round(leg.distanceNm))}
          unit="nm"
        />
        <Readout label="Time" value={clock(leg.minutes)} />
        <Readout
          label="Fuel"
          value={String(Math.round(leg.fuelGal))}
          unit="gal"
        />
        <Readout
          label="Cruise"
          value={num(brief.cruise.suggestedFt)}
          unit="ft"
        />
        <Readout label="Course" value={deg(brief.cruise.courseDeg)} />
        <Readout
          label="Highest ground"
          value={num(brief.cruise.highestGroundFt)}
          unit="ft"
        />
      </>
    );
  }
  // In flight, the ground that matters is what is still ahead.
  const ahead =
    brief && progress
      ? brief.profile.filter((point) => point.alongNm >= progress.alongNm - 2)
      : [];
  const highestFt = brief
    ? ahead.length
      ? Math.max(...ahead.map((point) => point.groundFt))
      : brief.cruise.highestGroundFt
    : null;
  const overFt =
    brief && highestFt !== null
      ? (progress && live.altFt != null
          ? live.altFt
          : brief.cruise.suggestedFt) - highestFt
      : null;

  const mapBlock = (
    <div className="t-split-map">
      <MoveMap
        leg={leg}
        brief={brief}
        live={live}
        source={source}
        weather={weather}
      />
      <div className="m-chips">
        {station && stretch && (
          <div className="m-chip">
            <strong>
              {station.ident} {frequencyLabel(station)}
            </strong>
            <span>
              {stretch.inboundCourse !== null
                ? `${deg(stretch.inboundCourse)} in`
                : ""}
              {stationInNm !== null
                ? `${stretch.inboundCourse !== null ? ", " : ""}${Math.round(Math.max(0, stationInNm))} nm`
                : ""}
            </span>
          </div>
        )}
        {descending && tod && (
          <div className="m-chip">
            <strong>
              {tod.toTodNm <= 0
                ? "Descend now"
                : `Descend in ${Math.round(tod.toTodNm)} nm`}
            </strong>
            <span>
              {tod.minutes !== null && tod.toTodNm > 0
                ? `${clock(tod.minutes)}, `
                : ""}
              to {feet(tod.levelOffFt)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
  const facts = (
    <>
      {highestFt !== null && (
        <div className="p-fact">
          <span>{ahead.length ? "Highest ahead" : "Highest"}</span>
          <strong>{feet(highestFt)}</strong>
        </div>
      )}
      {overFt !== null && (
        <div className="p-fact">
          <span>Clearance</span>
          <strong className={overFt < 1000 ? "low" : undefined}>
            {feet(overFt)}
          </strong>
        </div>
      )}
    </>
  );
  const profile =
    leg && brief ? (
      <Profile
        leg={leg}
        brief={brief}
        descent={descent}
        aircraft={
          progress && live.altFt != null
            ? { alongNm: progress.alongNm, altFt: live.altFt }
            : null
        }
        extras={extras}
      />
    ) : (
      <Empty>{leg ? "Getting the leg." : "No Journey leg."}</Empty>
    );
  const flight = (
    <Scroll>
      {upcoming && (
        <div className="t-table">
          <div className="t-tr head">
            <span className="c-name">
              {progress ? "Next waypoint" : "First waypoint"}
            </span>
            <span>DTK</span>
            <span>HDG</span>
            <span>Freq</span>
            <span>Dist</span>
            <span>ETE</span>
          </div>
          <div className="t-tr on">
            <span className="c-name">
              <strong>{upcoming.row.ident ?? upcoming.row.name}</strong>
              {upcoming.row.ident && <small>{upcoming.row.name}</small>}
            </span>
            <span className="c-big">{deg(upcoming.row.courseDeg)}</span>
            <span>
              {upcoming.row.headingDeg !== null
                ? deg(upcoming.row.headingDeg)
                : ""}
            </span>
            <span>{upcoming.row.frequency ?? ""}</span>
            <span>{Math.round(upcoming.inNm)} nm</span>
            <span>
              {progress
                ? gs > 30
                  ? clock((upcoming.inNm / gs) * 60)
                  : ""
                : clock(upcoming.row.legMinutes)}
            </span>
          </div>
          {after && (
            <div className="t-tr then">
              <span className="c-name">
                <strong>Then {after.ident ?? after.name}</strong>
              </span>
              <span>{deg(after.courseDeg)}</span>
              <span>
                {after.headingDeg !== null ? deg(after.headingDeg) : ""}
              </span>
              <span>{after.frequency ?? ""}</span>
              <span>{Math.round(after.legNm)} nm</span>
              <span>{clock(after.legMinutes)}</span>
            </div>
          )}
        </div>
      )}
      {descent && leg && (
        <Card
          title="Top of descent"
          aside={
            tod ? `${descent.angleDeg}° to ${feet(tod.levelOffFt)}` : undefined
          }
        >
          {descending && tod && (
            <Stats>
              <Stat
                label="Starts in"
                value={
                  tod.toTodNm <= 0 ? "Now" : String(Math.round(tod.toTodNm))
                }
                unit={tod.toTodNm <= 0 ? undefined : "nm"}
              />
              {tod.minutes !== null && tod.toTodNm > 0 && (
                <Stat label="Time" value={clock(tod.minutes)} />
              )}
            </Stats>
          )}
          <Switch
            label={`Pause the sim ${descent.minutesBefore} min before`}
            on={descent.pauseBeforeTod}
            onChange={onPause}
          />
        </Card>
      )}
      {cabin && cabin.parties.length > 0 && (
        <Card title="Aboard">
          <div className="t-list">
            {cabin.parties.map((party) => (
              <div key={party.partyId} className="t-item">
                <div className="t-item-main">
                  <strong>{party.summary}</strong>
                  {party.worst && <span>{party.worst}</span>}
                </div>
                <div className="t-item-side">
                  <Meter value={party.comfort} />
                  <span>comfort {Math.round(party.comfort)}</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card
        title="Weather here"
        aside={
          here
            ? `${here.weather.ident}${here.distanceNm >= 0.5 ? `, ${Math.round(here.distanceNm)} nm away` : ""}`
            : undefined
        }
      >
        {here ? (
          <>
            <Stats>
              <Stat
                label="Altimeter"
                value={
                  here.weather.altimeterInHg === null
                    ? "None"
                    : here.weather.altimeterInHg.toFixed(2)
                }
                unit="inHg"
              />
              <Stat
                label="Altimeter"
                value={
                  here.weather.altimeterHpa === null
                    ? "None"
                    : String(Math.round(here.weather.altimeterHpa))
                }
                unit="hPa"
              />
              {here.weather.category && (
                <Stat label="Conditions" value={here.weather.category} />
              )}
            </Stats>
            <Row label="Wind" value={windText(here.weather)} />
            <Row label="Sky" value={skyText(here.weather)} />
            <Row label="Reported" value={reportedAt(here.weather)} />
          </>
        ) : (
          <Empty>
            {live.connected
              ? "No report nearby."
              : "Shows once the sim is running."}
          </Empty>
        )}
        {live.connected && (
          <Action label="Refresh" onClick={onRefreshWeather} />
        )}
      </Card>
    </Scroll>
  );

  if (wide) {
    return (
      <div className="t-split">
        {readouts && <div className="d-strip">{readouts}</div>}
        <div className="t-wide">
          <div className="t-wide-main">
            {mapBlock}
            <div className="p-head">{facts}</div>
            <div className="t-wide-profile">{profile}</div>
          </div>
          <div className="t-wide-side">{flight}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="t-split">
      {readouts && <div className="d-strip">{readouts}</div>}
      {mapBlock}
      <div className="p-head">
        {facts}
        <div className="p-seg">
          <button
            type="button"
            className={pane === "profile" ? "on" : undefined}
            aria-pressed={pane === "profile"}
            onClick={() => setPane("profile")}
          >
            Profile
          </button>
          <button
            type="button"
            className={pane === "flight" ? "on" : undefined}
            aria-pressed={pane === "flight"}
            onClick={() => setPane("flight")}
          >
            Flight
          </button>
        </div>
      </div>
      <div className="t-split-low">{pane === "profile" ? profile : flight}</div>
    </div>
  );
}

function AirportPart({ card }: { card: Arrival | null }) {
  if (!card) return <Empty>Nothing on record for this airport.</Empty>;
  return (
    <>
      <div className="t-leg">
        <h2>{card.ident}</h2>
        <p className="t-leg-names">{card.name}</p>
      </div>
      <Card>
        <Stats>
          {card.likely && <Stat label="Likely runway" value={card.likely} />}
          <Stat label="Pattern" value={num(card.patternAltitudeFt)} unit="ft" />
          <Stat label="Field" value={num(card.elevationFt)} unit="ft" />
        </Stats>
      </Card>
      <Card title="Runways">
        <Runways card={card} />
      </Card>
      <Card title="Weather">
        {card.weather ? (
          <Report near={card.weather} ident={card.ident} />
        ) : (
          <Empty>No report nearby.</Empty>
        )}
      </Card>
    </>
  );
}

/** A leg as a flight plan: its totals, then every checkpoint in a table, the radio route and the winds. */
export function PlanPage({
  journey,
  leg,
  live,
  brief,
  isNext,
}: {
  journey: Journey;
  leg: Leg;
  live: LiveSim;
  brief: LegBrief | null;
  isNext: boolean;
}) {
  const flying =
    isNext &&
    live.connected &&
    live.onGround === false &&
    live.lat !== null &&
    live.lon !== null;
  const progress = flying
    ? routeProgress(leg, { lat: live.lat!, lon: live.lon! })
    : null;
  const segments = leg.vorRoute?.length ? routeSegments(leg) : [];
  const number = journey.legs.findIndex((other) => other.id === leg.id) + 1;
  if (!brief) return <Scroll>{<Empty>Getting the leg.</Empty>}</Scroll>;
  const next = progress ? nextCheckpoint(brief.navLog, progress.alongNm) : null;
  const nextIndex = progress ? (next?.index ?? brief.navLog.length) : null;
  const onSegment =
    progress && segments.length ? currentSegment(leg, progress.alongNm) : null;
  const { cruise } = brief;
  const last = brief.navLog[brief.navLog.length - 1];
  return (
    <Scroll resetKey={leg.id}>
      <LegTitle
        leg={leg}
        sub={`${isNext ? "Next leg" : "Leg"} ${number} of ${journey.legs.length}`}
      />
      <Card>
        <Stats>
          <Stat
            label="Distance"
            value={String(Math.round(leg.distanceNm))}
            unit="nm"
          />
          <Stat label="Time" value={hm(leg.minutes)} />
          <Stat
            label="Fuel"
            value={String(Math.round(leg.fuelGal))}
            unit="gal"
          />
          <Stat label="Cruise" value={num(cruise.suggestedFt)} unit="ft" />
          <Stat
            label="Highest ground"
            value={num(cruise.highestGroundFt)}
            unit="ft"
          />
          <Stat
            label="Course"
            value={deg(cruise.courseDeg)}
            unit={cruise.magnetic ? "mag" : "true"}
          />
        </Stats>
      </Card>
      <div className="t-table">
        <div className="t-tr head">
          <span className="c-name">Waypoint</span>
          <span>Course</span>
          <span>Heading</span>
          <span>Dist</span>
          <span>Time</span>
          <span>Fuel</span>
        </div>
        <div className={nextIndex !== null ? "t-tr done" : "t-tr"}>
          <span className="c-name">
            <strong>{leg.from.ident}</strong>
            <small>{leg.from.name}</small>
          </span>
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        {brief.navLog.map((row, i) => (
          <div
            key={i}
            className={`t-tr${nextIndex !== null && i < nextIndex ? " done" : ""}${i === nextIndex ? " on" : ""}`}
          >
            <span className="c-name">
              <strong>{place(row)}</strong>
              {row.ident && <small>{row.name}</small>}
            </span>
            <span>{deg(row.courseDeg)}</span>
            <span>{row.headingDeg !== null ? deg(row.headingDeg) : ""}</span>
            <span>{Math.round(row.legNm)}</span>
            <span>{clock(row.legMinutes)}</span>
            <span>{Math.round(row.fuelUsedGal)}</span>
          </div>
        ))}
        {last && (
          <div className="t-tr total">
            <span className="c-name">Total</span>
            <span />
            <span />
            <span>{Math.round(last.totalNm)}</span>
            <span>{clock(last.totalMinutes)}</span>
            <span>{Math.round(last.fuelUsedGal)}</span>
          </div>
        )}
      </div>
      {segments.length > 0 && (
        <Card title="Radio route">
          <div className="t-list">
            {segments.map((segment, i) => (
              <div
                key={i}
                className={`t-item${onSegment !== null && i < onSegment ? " done" : ""}${i === onSegment ? " on" : ""}`}
              >
                <div className="t-item-main">
                  <strong>
                    {pointLabel(segment.from)} to {pointLabel(segment.to)}
                  </strong>
                  <span>{guidance(segment)}</span>
                </div>
                <div className="t-item-side">
                  <strong>{Math.round(segment.distanceNm)} nm</strong>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title="Winds aloft" aside={cruise.winds ? "forecast" : undefined}>
        {cruise.winds ? (
          <div className="t-list">
            {cruise.winds.map((option) => (
              <div
                key={option.altitudeFt}
                className={
                  option.altitudeFt === cruise.suggestedFt
                    ? "t-item on"
                    : "t-item"
                }
              >
                <div className="t-item-main">
                  <strong>{feet(option.altitudeFt)}</strong>
                  <span>
                    {option.kts < 1
                      ? "Calm"
                      : `${deg(option.fromTrue)} true at ${Math.round(option.kts)} kt`}
                  </span>
                </div>
                <div className="t-item-side">
                  <strong>{Math.round(option.gsKts)} kt</strong>
                  <span>over the ground</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty>No winds forecast.</Empty>
        )}
        {cruise.heldByCeiling && (
          <Row
            label="Held under your ceiling"
            value={feet(journey.limits.maxAltitudeFt ?? 0)}
          />
        )}
      </Card>
    </Scroll>
  );
}

/** The airports at each end of a leg: runways and weather. */
export function AirportsPage({
  leg,
  brief,
}: {
  leg: Leg;
  brief: LegBrief | null;
}) {
  const [end, setEnd] = useState<"departure" | "arrival">("departure");
  return (
    <Picker
      items={[
        { key: "departure", label: `${leg.from.ident} departure` },
        { key: "arrival", label: `${leg.to.ident} arrival` },
      ]}
      picked={end}
      onPick={setEnd}
    >
      <Scroll resetKey={end}>
        {brief ? (
          <AirportPart card={brief[end]} />
        ) : (
          <Empty>Getting the leg.</Empty>
        )}
      </Scroll>
    </Picker>
  );
}

/** The whole Journey as a list of legs. Tapping one opens it. */
export function JourneyPage({
  journey,
  onOpen,
}: {
  journey: Journey;
  onOpen: (legId: string) => void;
}) {
  const stage = progressOf(journey);
  return (
    <Scroll>
      <div className="t-leg">
        <p className="t-leg-sub">
          Leg {Math.min(stage.legNumber, stage.legCount)} of {stage.legCount}
        </p>
        <h2>{journey.name}</h2>
      </div>
      <Card>
        <Stats>
          <Stat label="Left to fly" value={num(stage.remainingNm)} unit="nm" />
          <Stat label="Flying time left" value={hm(stage.remainingMinutes)} />
          <Stat
            label="Legs left"
            value={String(stage.legCount - stage.legNumber + 1)}
          />
        </Stats>
      </Card>
      <Card title="Legs">
        <div className="t-list">
          {journey.legs.map((leg, i) => (
            <button
              key={leg.id}
              type="button"
              className={`t-item${leg.status === "flown" ? " done" : ""}${leg.id === stage.next?.id ? " on" : ""}`}
              disabled={leg.status === "flown"}
              onClick={() => onOpen(leg.id)}
            >
              <div className="t-item-main">
                <strong>
                  {i + 1}. {leg.from.ident} to {leg.to.ident}
                </strong>
                <span>{leg.to.name}</span>
              </div>
              <div className="t-item-side">
                <strong>{Math.round(leg.distanceNm)} nm</strong>
                <span>
                  {leg.status === "flown"
                    ? "Flown"
                    : leg.id === stage.next?.id
                      ? "Next"
                      : hm(leg.minutes)}
                </span>
              </div>
            </button>
          ))}
        </div>
      </Card>
    </Scroll>
  );
}

export function LogbookPage({ flights }: { flights: TabletFlight[] | null }) {
  if (!flights) return <Scroll>{<Empty>Getting your logbook.</Empty>}</Scroll>;
  const done = flights.filter(({ flight }) => flight.status !== "in-progress");
  const minutes = done.reduce(
    (sum, { flight }) => sum + (airMinutes(flight) ?? 0),
    0,
  );
  return (
    <Scroll>
      <Card>
        <Stats>
          <Stat label="Latest flights" value={String(done.length)} />
          <Stat label="Time in the air" value={hm(minutes)} />
          <Stat
            label="Distance"
            value={num(
              done.reduce((sum, { flight }) => sum + flight.distanceNm, 0),
            )}
            unit="nm"
          />
        </Stats>
      </Card>
      <Card title="Flights">
        {done.length === 0 ? (
          <Empty>No flights logged yet.</Empty>
        ) : (
          <div className="t-list">
            {done.map(({ flight, from, to }) => {
              const air = airMinutes(flight);
              const touchdown = flight.landings.length
                ? flight.landings[flight.landings.length - 1].touchdownFpm
                : null;
              return (
                <div key={flight.id} className="t-item">
                  <div className="t-item-main">
                    <strong>
                      {from ?? "In the air"} to {to ?? "not landed"}
                    </strong>
                    <span>
                      {day(flight.startedAt)}
                      {flight.aircraft ? `, ${flight.aircraft.title}` : ""}
                    </span>
                  </div>
                  <div className="t-item-side">
                    <strong>{air === null ? "No takeoff" : hm(air)}</strong>
                    <span>
                      {Math.round(flight.distanceNm)} nm
                      {touchdown !== null
                        ? `, landed at ${Math.round(Math.abs(touchdown))} fpm`
                        : ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </Scroll>
  );
}

export function HangarPage({
  airframes,
  loadedKey,
}: {
  airframes: AirframeRecord[] | null;
  loadedKey: string | null;
}) {
  if (!airframes) return <Scroll>{<Empty>Getting your hangar.</Empty>}</Scroll>;
  const fuel = (record: AirframeRecord) =>
    Object.keys(record.snapshot.values).reduce(
      (sum, id) =>
        id.startsWith("fuel.") && id !== "fuel.selector1"
          ? sum +
            (Number((record.snapshot.values as Record<string, unknown>)[id]) ||
              0)
          : sum,
      0,
    );
  return (
    <Scroll>
      <Card title="Aircraft" aside={String(airframes.length)}>
        {airframes.length === 0 ? (
          <Empty>No aircraft yet.</Empty>
        ) : (
          <div className="t-list">
            {airframes.map((record) => (
              <div
                key={record.key}
                className={record.key === loadedKey ? "t-item on" : "t-item"}
              >
                <div className="t-item-main">
                  <strong>
                    {record.nickname ?? record.snapshot.aircraft.title}
                  </strong>
                  <span>
                    {[
                      record.snapshot.aircraft.atcId,
                      record.snapshot.aircraft.livery,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </div>
                <div className="t-item-side">
                  <strong>
                    {record.location
                      ? record.location.ident
                      : "Away from an airport"}
                  </strong>
                  <span>
                    {record.key === loadedKey ? "Loaded now, " : ""}
                    {Math.round(fuel(record))} gal
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </Scroll>
  );
}

const RULES: { title: string; note: string; rows: [string, string][] }[] = [
  {
    title: "VFR cruising altitudes",
    note: "United States, more than 3,000 ft above the ground, by magnetic course",
    rows: [
      ["000° to 179°", "Odd thousands plus 500: 3,500, 5,500, 7,500"],
      ["180° to 359°", "Even thousands plus 500: 4,500, 6,500, 8,500"],
    ],
  },
  {
    title: "IFR cruising altitudes",
    note: "United States, below 18,000 ft, by magnetic course",
    rows: [
      ["000° to 179°", "Odd thousands: 3,000, 5,000, 7,000"],
      ["180° to 359°", "Even thousands: 4,000, 6,000, 8,000"],
    ],
  },
];

export function RulesPage({ brief }: { brief: LegBrief | null }) {
  return (
    <Scroll>
      {brief && (
        <Card title="This leg">
          <Stats>
            <Stat
              label="Course"
              value={deg(brief.cruise.courseDeg)}
              unit={brief.cruise.magnetic ? "mag" : "true"}
            />
            <Stat
              label="VFR altitudes"
              value={brief.cruise.eastbound ? "Odd+500" : "Even+500"}
            />
            <Stat
              label="Planned cruise"
              value={num(brief.cruise.suggestedFt)}
              unit="ft"
            />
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
  );
}

export function SettingsPage({
  settings,
  onChange,
  facts,
}: {
  settings: Settings | null;
  onChange: (changes: Partial<Settings>) => void;
  facts: [string, string][];
}) {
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
                  descent: { ...settings.descent, pauseBeforeTod: on },
                })
              }
            />
            <Row
              label="Descent angle"
              value={`${settings.descent.angleDeg}°`}
            />
            <Row
              label="Level off above the field"
              value={feet(settings.descent.arriveAboveFieldFt)}
            />
          </Card>
          <Card title="Weather">
            <Switch
              label="Real-world weather and winds"
              on={settings.weather !== false}
              onChange={(on) => onChange({ weather: on })}
            />
            <Row label="Airport reports" value="aviationweather.gov" />
            <Row label="Winds aloft" value="Weather data by Open-Meteo.com" />
            <Row label="Map terrain" value="Terrain Tiles (Mapzen, on AWS)" />
            <Row
              label="Map borders, water, roads"
              value="Made with Natural Earth"
            />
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
  );
}

type MorePart = "hangar" | "rules" | "settings";

/** Everything that isn't needed for the flight at hand. */
export function MorePage({
  airframes,
  loadedKey,
  brief,
  settings,
  onChange,
  facts,
}: {
  airframes: AirframeRecord[] | null;
  loadedKey: string | null;
  brief: LegBrief | null;
  settings: Settings | null;
  onChange: (changes: Partial<Settings>) => void;
  facts: [string, string][];
}) {
  const [part, setPart] = useState<MorePart>("hangar");
  return (
    <Picker
      items={[
        { key: "hangar", label: "Hangar" },
        { key: "rules", label: "Flight rules" },
        { key: "settings", label: "Settings" },
      ]}
      picked={part}
      onPick={setPart}
    >
      {part === "hangar" ? (
        <HangarPage airframes={airframes} loadedKey={loadedKey} />
      ) : part === "rules" ? (
        <RulesPage brief={brief} />
      ) : (
        <SettingsPage settings={settings} onChange={onChange} facts={facts} />
      )}
    </Picker>
  );
}
