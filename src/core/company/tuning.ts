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
