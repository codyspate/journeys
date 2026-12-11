import { EventBus, FacilityLoader, FacilityRepository, FacilitySearchType, FlightPlanRouteManager, FlightPlanRouteUtils, ICAO, IcaoType } from '@microsoft/msfs-sdk'

/**
 * SPIKE. Hands a Journeys leg to the aircraft's avionics, through the sim's own flight plan route service. The leg
 * arrives as plain data (see src/core/simRoute.ts): airports by ident, stations by ident and position.
 *
 * Each station is looked up in the sim's own lists so the avionics get the real VOR or NDB. One the sim doesn't
 * know, or that sits somewhere else, goes as a plain position instead.
 */
const SAME_STATION_NM = 5
const WAIT_MS = 8000

const within = (promise, ms, what) => Promise.race([promise, new Promise((_resolve, reject) => setTimeout(() => reject(new Error(what)), ms))])

const nmBetween = (lat1, lon1, lat2, lon2) => {
  const rad = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2
  return 3440.065 * 2 * Math.asin(Math.min(1, Math.sqrt(a)))
}

let loader = null
const facilities = () => (loader = loader || new FacilityLoader(FacilityRepository.getRepository(new EventBus())))

/** The sim's own station for one of Journeys', or null when it has none there. */
async function simStation(fix) {
  try {
    const type = fix.kind === 'ndb' ? FacilitySearchType.Ndb : fix.kind === 'fix' ? FacilitySearchType.Intersection : FacilitySearchType.Vor
    const found = await within(facilities().findNearestFacilitiesByIdent(type, fix.ident, fix.lat, fix.lon, 1), WAIT_MS, 'no answer')
    const nearest = found && found[0]
    if (!nearest || nmBetween(fix.lat, fix.lon, nearest.lat, nearest.lon) > SAME_STATION_NM) return null
    return nearest.icaoStruct
  } catch (error) {
    return null
  }
}

export async function sendRoute(plan) {
  const manager = await within(FlightPlanRouteManager.getManager(), WAIT_MS, "The sim's flight plan service didn't answer.")
  const route = FlightPlanRouteUtils.emptyRoute()
  route.departureAirport = ICAO.value(IcaoType.Airport, '', '', plan.from)
  route.destinationAirport = ICAO.value(IcaoType.Airport, '', '', plan.to)
  let matched = 0
  let byPosition = 0
  for (const fix of plan.fixes) {
    const leg = FlightPlanRouteUtils.emptyEnrouteLeg()
    const icao = await simStation(fix)
    if (icao) {
      leg.fixIcao = icao
      matched++
    } else {
      leg.hasLatLon = true
      leg.lat = fix.lat
      leg.lon = fix.lon
      byPosition++
    }
    leg.name = fix.ident
    route.enroute.push(leg)
  }
  if (plan.cruiseFt) {
    const altitude = FlightPlanRouteUtils.emptyAltitude()
    altitude.altitude = plan.cruiseFt
    altitude.isFlightLevel = false
    route.cruiseAltitude = altitude
  }
  await within(manager.sendRouteToAvionics(route), WAIT_MS, "The sim's flight plan service didn't take the route.")
  return { matched, byPosition }
}
