// Every number that shapes carrying passengers and cargo lives in this file, so balancing is done in one place.
// Money is integer cents: 150_00 is $150.00.

export const TUNING = {
  /**
   * How a flight is checked. Weights are points taken off the flight's score; a weight of 0 is noted but costs nothing.
   * "Seconds" are sim seconds, and say how long something has to last before it counts.
   */
  procedures: {
    startingScore: 100,
    /** The speed limit under 10,000 ft. */
    lowAltitudeSpeed: { belowAltFt: 10_000, maxIasKts: 250, toleranceKts: 5, seconds: 10, weight: 10 },
    /** Taxi speed. The seconds either side of a takeoff or landing are the runway roll, and don't count. */
    taxi: { maxGsKts: 40, rollSeconds: 60, seconds: 3, weight: 5 },
    bank: { maxDeg: 45, seconds: 3, weight: 5 },
    pitch: { maxUpDeg: 25, maxDownDeg: 15, seconds: 3, weight: 5 },
    /** Jets are expected to take off with some flap set. */
    takeoffFlaps: { weight: 5 },
    /** Sink rate close to the ground before a landing. */
    approach: { belowAglFt: 1000, maxSinkFpm: 1000, seconds: 5, weight: 10 },
    lights: { seconds: 20, landingBelowAglFt: 1000, beaconWeight: 3, strobeWeight: 3, landingWeight: 3 },
    flapSpeed: { seconds: 2, weight: 8 },
    gearSpeed: { seconds: 2, weight: 8 },
    stall: { seconds: 2, weight: 5 },
    overspeed: { seconds: 2, weight: 8 },
    /** Fuel left at the last landing, measured against the fuel flow in the air. */
    reserve: { minutes: 30, weight: 10 },
    /** An engine start nobody saw, because the engines were running when tracking began. */
    engineStart: { unseenWeight: 0, beaconOffWeight: 3 },
    simRate: { above: 1, seconds: 60, weight: 0 },
    /** The seatbelt sign, on an aircraft seen to have one: on for each takeoff and landing. */
    seatbelts: { weight: 3 },
    /** Fairness checks. These always run, and never change the score. A flight that fails one carries nobody for pay. */
    fairness: {
      /** Fuel rising by more than this while airborne is a refuel in flight. */
      refuelGal: 1,
      /** Engines running in the air this long, in sim minutes, with no fuel used at all. */
      unlimitedFuelMinutes: 10,
      unlimitedFuelMinBurnGal: 0.01,
      /** A change this large in weight other than fuel, while airborne. */
      payloadChangeLb: 50
    }
  },
  /** Offers. Rates are cents; distances are nautical miles. */
  jobs: {
    /** A passenger and their bags. */
    passengerLb: 190,
    /** How many offers an airport has each day, by size. Scheduled service adds more. */
    perDay: { small: [2, 4], medium: [4, 7], large: [7, 11] },
    scheduledExtra: 2,
    /** Being known brings more offers: one more for each this many points of reputation above where everyone starts. */
    knownExtraEvery: 20,
    knownExtraMost: 4,
    /** The largest aircraft, in passenger seats, that an airport of each size has work for. */
    maxSeatsBySize: { small: 9, medium: 80, large: 400 },
    /** A runway this short, or any unpaved one, makes an airport bush country. */
    bushRunwayFt: 2600,
    /** How likely each kind is, as weights. */
    kindWeights: {
      bush: { bush: 6, charter: 2, cargo: 2, passengers: 1 },
      regular: { bush: 0, charter: 3, cargo: 3, passengers: 3 },
      scheduled: { bush: 0, charter: 2, cargo: 4, passengers: 6 }
    },
    /** Bush work is for aircraft with no more seats than this that can use an unpaved runway. */
    bushMaxSeats: 9,
    /** Smaller aircraft get more of the work: a type's share falls as its seats pass this number. */
    smallTypeBiasSeats: 8,
    /**
     * Where people and cargo want to go. A destination's pull is its size, raised to a power that depends on where
     * the trip starts, and falling with distance: at `halfNm` it is half what it would be next door.
     */
    demand: {
      sizePull: { small: 1, medium: 4, large: 10 },
      scheduledPull: 1.5,
      /** People from a small place mostly want the bigger places. From a hub they fan out in every direction. */
      peoplePower: { small: 1.5, medium: 1, large: 0.6 },
      /** Cargo goes the other way: out of the bigger places to the small ones, and from the small ones back in. */
      cargoOutPull: { small: 6, medium: 3, large: 2 },
      /** Bush work goes to bush strips this much more than anywhere else. */
      bushPull: 4,
      halfNm: { passengers: 250, cargo: 300, charter: 200, bush: 60 }
    },
    /** A lift part of the way: how often a passenger offer is one, how far beyond reach they may be heading, and the fare. */
    partWay: { chance: 0.2, beyondFactor: 3, payShare: 0.85 },
    /** Loads are drawn between these shares of what the aircraft type holds. */
    passengerShare: [0.35, 1],
    cargoShare: [0.2, 1],
    /** The lightest cargo, and how often bush work is cargo rather than passengers. */
    minCargoLb: 50,
    bushCargoChance: 0.5,
    /** Shortest and longest trip for each kind. */
    distanceNm: { passengers: [60, 1800], cargo: [50, 1800], charter: [80, 900], bush: [15, 160] },
    /** The share of an aircraft's range a trip may ask of it, leaving a reserve. */
    usableRange: 0.8,
    /** Flat part of every fare. */
    baseFeeCents: 80_00,
    /** Fare per passenger per mile, by how many passengers there are. Bigger groups pay less each. */
    passengerMileCents: [
      { upTo: 3, cents: 110 },
      { upTo: 9, cents: 100 },
      { upTo: 19, cents: 70 },
      { upTo: 80, cents: 42 },
      { upTo: Infinity, cents: 24 }
    ],
    /** Fare per pound per mile, by how heavy the load is. */
    poundMileCents: [
      { upTo: 700, cents: 0.5 },
      { upTo: 3000, cents: 0.45 },
      { upTo: 16_000, cents: 0.2 },
      { upTo: Infinity, cents: 0.11 }
    ],
    kindPay: { passengers: 1, cargo: 1, charter: 1.25, bush: 1.4 },
    /** Extra for a destination with a short or unpaved runway. */
    hardDestinationPay: 1.15,
    /** Urgent trips are due sooner and pay more. */
    urgentChance: 0.25,
    urgentPay: 1.3,
    /** How long after an offer closes they need to be there. */
    dueHours: { urgent: [4, 10], normal: [36, 96] },
    /** Fares rise a little with reputation: this much at 100, nothing at 0. */
    reputationPay: 0.2,
    /** The reputation needed, by how many seats the aircraft it was drawn for has. Ordinary work in small aircraft needs none. */
    minReputation: [
      { upToSeats: 6, reputation: 0 },
      { upToSeats: 12, reputation: 30 },
      { upToSeats: 80, reputation: 55 },
      { upToSeats: Infinity, reputation: 75 }
    ],
    /** Loads that need trust ask for some reputation whatever the aircraft. */
    trustReputation: { fragile: 30, medical: 35 },
    /** How likely each kind of traveller and cargo is, as weights. */
    travellers: { regular: 6, nervous: 2, sightseer: 1, connection: 2, medical: 1 },
    cargoKinds: { general: 5, fragile: 2, perishable: 2, livestock: 1 },
    /** A party still not there this long after they needed to be gives up. */
    giveUpAfterDueHours: 48
  },
  /** Putting a load into the aircraft in the sim. */
  /** Reading what an aircraft can carry from the sim. */
  capacity: {
    /** A reading that leaves less room than this is taken as wrong, and the kind of aircraft is used instead. */
    leastPayloadLb: 100,
    /** The loaded aircraft is read again no sooner than this. */
    everyMs: 20_000
  },
  payload: {
    /** A station counts as set when it reads back this close to what was asked. */
    matchLb: 2,
    /** How long the sim gets to take the new weights before they are read back. */
    settleMs: 700,
    /** The sim has at most this many payload stations. */
    maxStations: 15,
    /** Slower than this counts as standing still. */
    stoppedKts: 2
  },
  /** Checking a flight's load, and what a flight costs. */
  settlement: {
    /** Taking off or parking this close to an airport counts as being there. */
    atAirportNm: 3,
    /** The aircraft must carry at least this share of the load taken on. */
    payloadTolerance: 0.1,
    /** The pilot is part of what the aircraft weighs, and not part of the load. */
    pilotLb: 170,
    /** The lightest and heaviest pilot the player can set. */
    pilotLbRange: [80, 400],
    /** Game prices for fuel, in cents a gallon, by airport size. Away from any airport counts as small. */
    fuelCentsPerGal: {
      avgas: { small: 620, medium: 680, large: 760 },
      'jet-a': { small: 540, medium: 580, large: 640 }
    },
    /** Less than this added between flights is a gauge wobble, not a fill-up. */
    minFuelUpliftGal: 0.5,
    /** Landing fee: a base by airport size, times the aircraft's payload in thousands of pounds (at least the minimum). */
    landingFee: { baseCents: { small: 10_00, medium: 35_00, large: 120_00 }, minFactor: 0.5, unknownPayloadLb: 1000 }
  },
  /**
   * How a flight feels in the back. Each thing that happens takes points off a party's comfort, out of 100, times
   * how much that kind of traveller or cargo minds it.
   */
  comfort: {
    /** Where everyone starts: content, with a little room to be pleased. */
    starting: 95,
    /** Banking past each angle for a few seconds. The steepest that applies counts, once per turn. */
    bank: { seconds: 3, levels: [{ overDeg: 45, points: 5 }, { overDeg: 30, points: 2 }] },
    pitch: { seconds: 3, maxUpDeg: 15, maxDownDeg: 10, points: 2 },
    /** G outside the gentle band, then outside the rough one. */
    g: { gentle: [0.5, 1.6], rough: [0.2, 2], gentlePoints: 3, roughPoints: 6 },
    /** Climbing or descending this fast for this long, in a cabin that isn't pressurised. */
    cabinRate: { fpm: 1200, seconds: 20, points: 2 },
    /** Losing this much ground speed in one second on the ground. */
    braking: { ktsPerSecond: 7, points: 2 },
    /** Taxiing faster than this. The seconds either side of a takeoff or landing are the runway roll, and don't count. */
    taxi: { maxGsKts: 30, seconds: 3, rollSeconds: 60, points: 1 },
    /** The touchdown, by how fast the aircraft was coming down. The hardest level that applies counts. */
    touchdown: [
      { overFpm: 600, points: 10 },
      { overFpm: 400, points: 5 },
      { overFpm: 250, points: 2 }
    ],
    /** A touchdown gentler than this, with no bounce, gives a little back. */
    greaser: { underFpm: 150, points: 2 },
    bounce: { points: 2 },
    stall: { points: 3 },
    overspeed: { points: 3 },
    /** Sightseers enjoy a flight spent mostly low: this share of the time in the air under this height. */
    lowAndSlow: { belowAglFt: 3500, share: 0.5, points: 4 },
    /** No one thing can take more than this off in one flight. */
    mostPerLine: 25,
    /** How much each kind minds each thing. 1 is an ordinary traveller. `late` scales what arriving late takes off the fare. */
    minds: {
      regular: { turns: 1, pitch: 1, g: 1, cabinRate: 1, braking: 1, taxi: 1, touchdown: 1, bounce: 1, stall: 1, overspeed: 1, lowAndSlow: 0, late: 1 },
      nervous: { turns: 2, pitch: 2, g: 2, cabinRate: 1.5, braking: 1.5, taxi: 1, touchdown: 1.5, bounce: 2, stall: 2, overspeed: 2, lowAndSlow: 0, late: 1 },
      sightseer: { turns: 0.5, pitch: 1, g: 1, cabinRate: 1, braking: 1, taxi: 1, touchdown: 1, bounce: 1, stall: 1, overspeed: 1, lowAndSlow: 1, late: 0 },
      connection: { turns: 1, pitch: 1, g: 1, cabinRate: 1, braking: 1, taxi: 1, touchdown: 1, bounce: 1, stall: 1, overspeed: 1, lowAndSlow: 0, late: 2 },
      medical: { turns: 1.5, pitch: 1.5, g: 1.5, cabinRate: 1.5, braking: 1.5, taxi: 1, touchdown: 1.5, bounce: 1.5, stall: 1.5, overspeed: 1.5, lowAndSlow: 0, late: 1.5 },
      general: { turns: 0, pitch: 0, g: 0.3, cabinRate: 0, braking: 0, taxi: 0, touchdown: 0.3, bounce: 0, stall: 0, overspeed: 0, lowAndSlow: 0, late: 1 },
      fragile: { turns: 0, pitch: 0, g: 2, cabinRate: 0, braking: 1, taxi: 0, touchdown: 2, bounce: 2, stall: 0, overspeed: 0, lowAndSlow: 0, late: 1 },
      perishable: { turns: 0, pitch: 0, g: 0.2, cabinRate: 0, braking: 0, taxi: 0, touchdown: 0.2, bounce: 0, stall: 0, overspeed: 0, lowAndSlow: 0, late: 2 },
      livestock: { turns: 1, pitch: 1, g: 1, cabinRate: 0.5, braking: 1, taxi: 0, touchdown: 1, bounce: 1, stall: 0, overspeed: 0, lowAndSlow: 0, late: 1.5 }
    }
  },
  /** What is paid, and what it does to the pilot's name. */
  fare: {
    /** Comfort at or above `fullAt` pays the whole fare. Below it the fare falls evenly, to nothing at `nothingAt`. */
    fullAt: 85,
    nothingAt: 25,
    /** A very comfortable flight pays a little more. */
    bonusAt: 97,
    bonus: 0.05,
    /** Arriving late takes this share of the fare for each hour, up to a limit, times how much they mind. */
    late: { perHour: 0.03, max: 0.4 },
    /** Let off near where they were going, with a way to travel on: this share of what delivering them would have paid. */
    nearbyShare: 0.5,
    /** "Near" is within this share of the trip's length of where they were going, and never less than the minimum. */
    nearbyTripShare: 0.15,
    nearbyMinNm: 15,
    /** Taking a party and letting them go again this soon, before flying, costs nothing. */
    changeOfMindMinutes: 10
  },
  /** Reputation belongs to places, 0..100. */
  reputation: {
    /** Unknown, not disliked. */
    starting: 20,
    /** What happened at an airport counts for half as much this far away. */
    halfNm: 120,
    delivered: 1,
    /** On top, for a comfortable flight and for one flown by the book. */
    comfortable: { comfortAt: 90, points: 1 },
    byTheBook: { scoreAt: 90, points: 1 },
    /** A delivery nobody enjoyed, or a late one, does nothing for it. */
    uncomfortableBelow: 50,
    uncomfortable: -1,
    neverFlown: -2,
    stranded: -4
  }
} as const
