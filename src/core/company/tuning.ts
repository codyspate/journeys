import type { Difficulty } from '../../shared/company'

// Every number that shapes the company's money and rules lives in this file, so balancing is done in one place.
// Money is integer cents: 150_000_00 is $150,000.00.

export interface StartingLoanTerms {
  principalCents: number
  annualRateBps: number
  termMonths: number
}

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
    /** Fairness checks. These always run, and never change the score: a job decides what they mean. */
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
  /** The job board. Rates are cents; distances are nautical miles. */
  jobs: {
    /** A passenger and their bags. */
    passengerLb: 190,
    /** How many jobs an airport posts each day, by size. Scheduled service adds more. */
    perDay: { small: [2, 4], medium: [4, 7], large: [7, 11] },
    scheduledExtra: 2,
    /** The largest aircraft, in passenger seats, that an airport of each size offers work for. */
    maxSeatsBySize: { small: 9, medium: 80, large: 400 },
    /** A runway this short, or any unpaved one, makes an airport bush country. */
    bushRunwayFt: 2600,
    /** How likely each kind is, as weights. Ferry work waits for the fleet milestone, when there are aircraft to move. */
    kindWeights: {
      bush: { bush: 6, charter: 2, cargo: 2, passengers: 1, ferry: 0 },
      regular: { bush: 0, charter: 3, cargo: 3, passengers: 3, ferry: 0 },
      scheduled: { bush: 0, charter: 2, cargo: 4, passengers: 6, ferry: 0 }
    },
    /** Bush work is for aircraft with no more seats than this that can use an unpaved runway. */
    bushMaxSeats: 9,
    /** Smaller aircraft get more of the work: a type's share falls as its seats pass this number. */
    smallTypeBiasSeats: 8,
    /** Above 1, trips lean toward the short end of their range. */
    shortTripBias: 2,
    /** How far either side of the distance first drawn a destination may be, as a share of it. */
    destinationSpread: 0.25,
    /** How much likelier a destination that suits the kind of work is than one that doesn't. */
    suitedDestination: 4,
    /** Loads are drawn between these shares of what the aircraft type holds. */
    passengerShare: [0.35, 1],
    cargoShare: [0.2, 1],
    /** The lightest cargo job, and how often bush work is cargo rather than passengers. */
    minCargoLb: 50,
    bushCargoChance: 0.5,
    /** Shortest and longest trip for each kind. */
    distanceNm: { passengers: [60, 1800], cargo: [50, 1800], charter: [80, 900], bush: [15, 160], ferry: [100, 900] },
    /** The share of an aircraft's range a job may ask of it, leaving a reserve. */
    usableRange: 0.8,
    /** Flat part of every job's pay. */
    baseFeeCents: 80_00,
    /** Pay per passenger per mile, by how many passengers the job carries. Bigger loads pay less each. */
    passengerMileCents: [
      { upTo: 3, cents: 110 },
      { upTo: 9, cents: 100 },
      { upTo: 19, cents: 70 },
      { upTo: 80, cents: 42 },
      { upTo: Infinity, cents: 24 }
    ],
    /** Pay per pound per mile, by how heavy the load is. */
    poundMileCents: [
      { upTo: 700, cents: 0.5 },
      { upTo: 3000, cents: 0.45 },
      { upTo: 16_000, cents: 0.2 },
      { upTo: Infinity, cents: 0.11 }
    ],
    kindPay: { passengers: 1, cargo: 1, charter: 1.25, bush: 1.4, ferry: 1 },
    /** Extra for a destination with a short or unpaved runway. */
    hardDestinationPay: 1.15,
    /** Urgent jobs are due sooner and pay more. */
    urgentChance: 0.25,
    urgentPay: 1.3,
    /** How long after an offer closes the job is due. */
    dueHours: { urgent: [4, 10], normal: [36, 96] },
    /** Pay rises a little with reputation: this much at 100, nothing at 0. */
    reputationPay: 0.2,
    difficultyPay: { relaxed: 1.25, standard: 1, hard: 0.85 },
    /** The reputation needed for a job, by how many seats its aircraft has. */
    minReputation: [
      { upToSeats: 6, reputation: 0 },
      { upToSeats: 12, reputation: 30 },
      { upToSeats: 80, reputation: 55 },
      { upToSeats: Infinity, reputation: 75 }
    ],
    /** A job still unfinished this long after it was due has failed. */
    failAfterDueHours: 48
  },
  /** Company time. */
  clock: {
    /** Payments, leases and depreciation come round every 30 days of company time. */
    monthMs: 30 * 24 * 3_600_000,
    /** After longer away than this, the rest of the time is skipped, so a long break doesn't sink the company. */
    catchUpDays: { relaxed: 3, standard: 7, hard: 14 }
  },
  /** Buying, leasing and selling aircraft. */
  fleet: {
    /** A lease costs this share of the list price each month, for at least this many months. */
    leaseMonthlyShare: 0.012,
    leaseTermMonths: 12,
    /** Ending a lease inside its term costs this many months' payments. */
    leaseEarlyEndMonths: 1,
    /** What a dealer pays for an aircraft in perfect condition, as a share of list price. */
    resaleShare: 0.85,
    /** The share of that kept by an aircraft at zero condition. Condition in between is pro rata. */
    resaleWornShare: 0.4,
    /** Resale falls by this share for each 1,000 hours flown for the company, down to a floor. */
    resalePerThousandHours: 0.1,
    resaleHoursFloor: 0.5,
    /** The books write an aircraft down to this share of its price, evenly over this many months. */
    residualShare: 0.3,
    depreciationMonths: 120
  },
  /** How flying wears an owned or leased aircraft. Amounts are points of condition, out of 100. */
  wear: {
    perHour: 0.05,
    /** Touchdowns harder than each rate. The hardest one that applies counts. */
    hardLanding: [
      { overFpm: 900, points: 8 },
      { overFpm: 600, points: 3 },
      { overFpm: 400, points: 1 }
    ],
    perBounce: 0.5,
    /** Peak G above each level. The highest one that applies counts. */
    highG: [
      { overG: 3.5, points: 4 },
      { overG: 2.5, points: 1 }
    ],
    perOverspeed: 1,
    perStall: 0.3,
    /** Stall warnings past this many on one flight add nothing more. */
    stallsCounted: 5,
    crash: 40,
    difficulty: { relaxed: 0.6, standard: 1, hard: 1.5 }
  },
  /** The shop. */
  maintenance: {
    /** Below this condition an aircraft is grounded until repaired. */
    groundedBelow: { relaxed: 20, standard: 35, hard: 50 },
    /** An inspection costs this many hours of the type's hourly maintenance, and takes this long. */
    inspectionHoursOfCost: 25,
    inspectionHours: 24,
    /** Repair costs this share of list price for each point of condition put back, and takes this long a point. */
    repairSharePerPoint: 0.0004,
    repairHoursPerPoint: 0.5,
    repairMinHours: 4,
    /** Less wear than this isn't worth a repair. */
    repairMinPoints: 1,
    /** Away from the home base, a large airport's shop charges this much more. */
    awayFactor: 1.5
  },
  /** Borrowing. */
  loans: {
    /** The most the company can owe in total, before anything it owns is counted. */
    baseLimitCents: { relaxed: 500_000_00, standard: 300_000_00, hard: 200_000_00 },
    /** On top of that, this share of what its owned aircraft are worth in the books. */
    limitShareOfFleet: 0.6,
    annualRateBps: { relaxed: 600, standard: 800, hard: 1000 },
    termsMonths: [12, 36, 60],
    minimumCents: 5_000_00
  },
  /** Hired pilots. */
  staff: {
    /** New people to hire come round this often, this many at a time. */
    offersEveryMs: 7 * 24 * 3_600_000,
    offers: 4,
    /** Monthly pay by rating, 1 to 5. */
    monthlySalaryCents: [2_400_00, 3_200_00, 4_400_00, 6_200_00, 8_800_00],
    /** A pilot can fly a type whose list price is under the limit for their rating. Rating 5 flies anything. */
    ratingPriceLimitCents: [250_000_00, 1_000_000_00, 4_000_000_00, 20_000_000_00],
    /** Hours in the logbook when they apply, by rating: from, to. */
    hours: [
      [250, 900],
      [800, 2500],
      [2000, 5000],
      [4500, 9000],
      [8000, 16000]
    ]
  },
  /** Flights by hired pilots. */
  ai: {
    /** Added to distance over cruise speed, for taxi, climb and the approach. */
    groundHours: 0.3,
    /** The chance a flight runs long: a base, less for each rating point, more in a worn aircraft. */
    delayChance: { base: 0.3, perRating: -0.04, wornBelow: 60, worn: 0.1 },
    /** How much longer a delayed flight takes. */
    delayFactor: [1.15, 1.6],
    /** Touchdown rate, fpm, by rating: from, to. Anything over the hard-landing levels wears the aircraft. */
    touchdownFpm: [
      [150, 750],
      [120, 620],
      [100, 500],
      [80, 420],
      [60, 340]
    ],
    /** Rest after a flight: this share of its length, at least the minimum. */
    restShare: 0.5,
    restMinHours: 1,
    /** With nothing to do right now, a pilot on the standing rule looks again after this long. */
    lookEveryHours: 1
  },
  /** Putting a job's load into the aircraft in the sim. */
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
  /** Checking a flight against its job, and paying for it. */
  settlement: {
    /** Taking off or parking this close to an airport counts as being there. */
    atAirportNm: 3,
    /** The aircraft must carry at least this share of the job's load. */
    payloadTolerance: 0.1,
    /** The pilot is part of what the aircraft weighs, and not part of the job's load. */
    pilotLb: 170,
    /** The lightest and heaviest pilot the player can set. */
    pilotLbRange: [80, 400],
    /** A gentle landing with no bounce earns this share of the pay on top. */
    smoothLanding: { maxFpm: 180, bonus: 0.02 },
    /** Arriving late takes this share of the pay for each hour, up to a limit. None on relaxed. */
    latePenalty: {
      relaxed: { perHour: 0, max: 0, reputation: 0 },
      standard: { perHour: 0.03, max: 0.4, reputation: 0 },
      hard: { perHour: 0.05, max: 0.6, reputation: -3 }
    },
    reputation: { onTime: 1, failed: -4, abandoned: -2 },
    /** Game prices for fuel, in cents a gallon, by airport size. Away from any airport counts as small. */
    fuelCentsPerGal: {
      avgas: { small: 620, medium: 680, large: 760 },
      'jet-a': { small: 540, medium: 580, large: 640 }
    },
    /** Less than this added between flights is a gauge wobble, not a fill-up. */
    minFuelUpliftGal: 0.5,
    /** Landing fee: a base by airport size, times the aircraft's payload in thousands of pounds (at least the minimum). */
    landingFee: { baseCents: { small: 10_00, medium: 35_00, large: 120_00 }, minFactor: 0.5 }
  },
  setup: {
    nameMaxLength: 40,
    callsignMaxLength: 12,
    /** 0..100. A new company is unknown, not disliked. */
    startingReputation: 20,
    /** What the owner puts in on day one, and what the bank lends on top. */
    starting: {
      relaxed: { capitalCents: 150_000_00, loan: null },
      standard: { capitalCents: 75_000_00, loan: null },
      hard: { capitalCents: 20_000_00, loan: { principalCents: 60_000_00, annualRateBps: 800, termMonths: 60 } }
    } satisfies Record<Difficulty, { capitalCents: number; loan: StartingLoanTerms | null }>
  }
} as const
