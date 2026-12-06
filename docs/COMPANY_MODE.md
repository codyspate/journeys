# Company mode: Design Spec

An optional, app-wide mode that turns Journeys into an aviation business sim: a company with money, aircraft, jobs, staff
and AI pilots. It is a deliberate exception to the "no barriers, no economy" principle in [SPEC.md](SPEC.md). **Journeys
mode stays the default and is unchanged.**

**Under review.** [PASSENGERS_AND_CARGO.md](PASSENGERS_AND_CARGO.md) proposes a different direction: carrying people and cargo
as part of Journeys, with no company to manage. Until that is decided, nothing more is built here.

Status: in progress. **C0, C0.5, C1, C3 and C4 are built** (mode switch, setup, `company.db`, ledger, Books, recorder
additions, flight checks, the job board, settling flights, a fleet that is rented, leased or bought, with wear, the
shop, depreciation, loans and the company clock, and hired pilots who fly jobs in aircraft kept for them). **C2's
payload loading is built but not yet checked in the sim.** C5 is still a draft. Section 11 lists where the build differs from this draft and why.

## 1. Principles for this mode

1. **Opt-in, app-wide, reversible.** One setting switches the whole app between Journeys mode and Company mode.
   Switching back never deletes the company. It is set aside and waits.
2. **Rules are the point here.** In Company mode the app may say "no": not enough cash, the aircraft is due for
   maintenance, the job needs a longer runway. Every "no" says why and what the player can do about it.
3. **Journeys mode is never touched.** Company code may read the logbook, airframes and airports. It never changes
   Journeys data, and Journeys code never depends on the company.
4. **Local and offline.** No account, no server. The world advances on real time while the app is closed, worked out
   when it opens again.
5. **Fair and explainable.** Every number that affects money can be traced to a ledger entry, a flight or a rule. Random
   events come from a seeded generator, so working out the same history twice gives the same result.
6. **Own design, own numbers.** This is built from scratch. Do not copy other products' data, formulas, names or assets.

## 2. Scope

### In v1

| Area | What it does |
|---|---|
| Company | Name, callsign, home base, cash, reputation, difficulty preset |
| Ledger | Double-entry books for every money movement. Balances, an income statement and a cash-flow view. |
| Jobs | Passenger, cargo, charter, bush and ferry jobs generated from the airport database |
| Flying a job | Accept, load payload, fly, land, park. The job is checked against the logged flight. |
| Fleet | Buy, lease or rent aircraft. Hours, condition, location and assignment. |
| Costs | Fuel, landing fees, parking, maintenance, lease and loan payments, salaries |
| Maintenance | Wear from how the aircraft was flown, plus inspections due by hours |
| Bases | Home base plus bought bases. Jobs are sourced around bases. Some maintenance needs a base or a large airport. |
| Staff | Hired pilots with a home, a rating, hours and pay |
| AI pilots | Hired pilots fly jobs in company aircraft while the player is away, settled when the app opens |
| Loans | Starting loan and optional extra borrowing with scheduled repayments |
| Reputation | Rises with on-time, smooth, completed jobs. Unlocks better-paying work. |

### Later, or never in this app

| Item | Why |
|---|---|
| Shared world economy, leaderboards, multiplayer virtual airlines | Needs a server and accounts. If it ever happens, it is a separate optional service. |
| Real airline timetables as jobs | Licensing and data source questions |
| Passenger and cabin announcements, ATC | Other tools already do this well |

## 3. The mode switch

New setting, app-wide:

```ts
// src/shared/airframe.ts
export type AppMode = 'journeys' | 'company'

export interface Settings {
  // ...existing
  mode?: AppMode           // default 'journeys'. Missing, as in settings saved before this existed, means 'journeys'.
}
```

The two forced settings below are not written over the player's own. `effectiveSettings()` in
`src/core/company/mode.ts` gives the settings in force, and the stored choices apply again in Journeys mode.

- **Turning Company mode on** the first time opens company setup: name, callsign, home base and difficulty. Choosing a
  starting aircraft (rent, lease or buy) joins setup when the fleet exists, in C1. Later times go straight to the
  company.
- **While in Company mode:**
  - No teleport is forced on and its setting is hidden. A job only counts if the aircraft flies it from where it is.
  - Save aircraft location is forced on. Company aircraft are where the company left them, including after AI pilots
    flew them.
  - The logbook, atlas, flight maps, kneeboard and leg brief all still work. A job's leg gets the same brief as a
    Journey leg.
  - Journeys (the trip planner) stays available as a planning tool. Its legs can be linked to jobs, but nothing requires
    that.
- **Turning it off** pauses the company clock (see 6.4), so nothing is charged while the player is in Journeys mode.
  Flights flown in Journeys mode never count for the company, even in company aircraft.
- The header shows a "Company mode" badge while the mode is on. In Journeys mode the header is exactly as before.

## 4. Storage

A separate SQLite file, `%APPDATA%\journeys\company.db`, using `node:sqlite` like the logbook.

- Journeys data stays exactly as it is. Deleting `company.db` resets the company and nothing else.
- **Back up now** includes `company.db`. The backup manifest gains `companies: number`, and older backups without it
  still restore.
  - A backup that holds a company is written as backup version 2, so a version of Journeys from before Company mode
    refuses it rather than restoring the logbook and silently dropping the company. A backup with no `company.db` is
    still version 1 and is otherwise written exactly as before.
  - Restoring a backup that has no `company.db` leaves the current company where it is. Restoring one that has it sets
    the current company aside with the rest of the data, never deleting it.
- The file is not opened or created until Company mode is first turned on.
- The ledger tables are append-only in the database itself: triggers refuse any update or delete, and a unique index
  refuses a second entry with the same idempotency key for a company.
- Schema changes follow the existing rule: cope with older data, never lose it.

## 5. Data model

All money is **integer cents** in one currency (USD), never floats. All times are UTC epoch milliseconds.

```ts
// src/shared/company.ts

export type Difficulty = 'relaxed' | 'standard' | 'hard'

export interface Company {
  id: string
  name: string
  callsign: string
  homeBase: string            // airport ident
  difficulty: Difficulty
  createdAt: number
  clock: CompanyClock
  reputation: number          // 0..100
  seed: string                // for all random draws
}

export interface CompanyClock {
  /** Company time that has been fully worked out. */
  settledThrough: number
  /** Set while Company mode is off. Time between pausedAt and resume is skipped. */
  pausedAt: number | null
}

// ---- Ledger ----

export type AccountKind = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'

export interface Account {
  code: string                // '1000' Cash, '1500' Aircraft at cost, '2000' Loans payable, '5000' Fuel ... (table below)
  name: string
  kind: AccountKind
}

export interface JournalEntry {
  id: string
  postedAt: number
  /** Unique per business event, so replaying an event never posts twice. */
  idempotencyKey: string      // e.g. `job:${jobId}:payout`, `flight:${flightId}:fuel`
  memo: string
  source: EntrySource
  lines: EntryLine[]          // debits and credits sum to zero
  reverses?: string           // entry id. Mistakes are reversed, never edited or deleted.
}

export interface EntryLine {
  account: string             // account code
  amountCents: number         // + debit, - credit, never zero
  aircraftId?: string         // for per-aircraft profit
}

export type EntrySource =
  | { kind: 'job'; jobId: string; flightId: string | null }
  | { kind: 'flight'; flightId: string }
  | { kind: 'purchase' | 'sale' | 'lease' | 'maintenance' | 'depreciation'; aircraftId: string }
  | { kind: 'salary'; staffId: string }
  | { kind: 'loan'; loanId: string }
  | { kind: 'base'; ident: string }
  | { kind: 'setup' }

// ---- Fleet ----

export interface AircraftType {
  id: string                  // 'c172', 'pa24', 'b350', 'a320' ...
  name: string
  /** MSFS aircraft titles that count as this type. Matched against airframe keys. */
  titles: string[]
  seats: number               // passenger seats, not counting the pilot
  maxPayloadLb: number
  cruiseKts: number
  rangeNm: number
  fuelGph: number
  fuelType: 'avgas' | 'jet-a'
  minRunwayFt: number
  needsHardRunway: boolean
  listPriceCents: number
  hourlyRentCents: number     // per hour from start to parked
  hourlyMaintenanceCents: number
  inspectionEveryHours: number
}

export type Ownership =
  // depreciatedCents: how much of the price the books have written off, a month at a time.
  | { kind: 'owned'; boughtAt: number; priceCents: number; depreciatedCents: number; nextDepreciationAt: number }
  // endsAt: the end of the agreed term. The lease carries on month to month after it.
  | { kind: 'leased'; monthlyCents: number; endsAt: number; nextPaymentAt: number; paymentsMade: number }
  | { kind: 'rented'; hourlyCents: number }

export interface CompanyAircraft {
  id: string
  typeId: string
  /** Links to the Journeys airframe the player flies. Null for aircraft only AI pilots fly. */
  airframeKey: string | null
  registration: string
  ownership: Ownership
  location: string            // airport ident, or '' when not at a known airport
  hours: number
  hoursSinceInspection: number
  condition: number           // 0..100
  status: 'available' | 'on-job' | 'in-maintenance' | 'grounded'
  assignedTo: string | null   // staff id or 'player'
  busyUntil: number | null
  work?: 'inspection' | 'repair' | 'inspection and repair'   // what the shop is doing while it is in maintenance
  joinedAt: number            // flights before this never count
  returnedAt?: number         // handed back, lease ended or sold: it stays on record for the books
}

// ---- Jobs ----

export type JobKind = 'passengers' | 'cargo' | 'charter' | 'bush' | 'ferry'

export interface Job {
  id: string
  kind: JobKind
  from: string
  to: string
  distanceNm: number
  passengers: number
  cargoLb: number
  payCents: number
  postedAt: number
  expiresAt: number
  dueBy: number
  minReputation: number
  status: 'offered' | 'accepted' | 'in-progress' | 'completed' | 'failed' | 'expired' | 'abandoned'
  acceptedAt?: number
  aircraftId?: string
  flownBy?: 'player' | string // staff id
  flightId?: string
  result?: JobResult
}

export interface JobResult {
  completedAt: number
  onTime: boolean
  payoutCents: number
  bonusCents: number
  penaltyCents: number
  reputationDelta: number
  notes: string[]             // plain words: "Landed 22 minutes late", "Smooth landing: +2% bonus"
}

// ---- Staff, bases, loans ----

export interface StaffPilot {
  id: string
  name: string
  homeBase: string
  rating: number              // 1..5, sets which types they can fly and how well
  typeRatings: string[]
  hours: number
  monthlySalaryCents: number
  hiredAt: number
  status: 'available' | 'flying' | 'resting'
  availableAt: number
  candidateId: string         // the offer they were hired from, so the same person isn't offered again
  nextSalaryAt: number
  salariesPaid: number
  aircraftId: string | null   // the company aircraft they fly
  takesJobs: boolean          // the standing rule: when free, take the best job on offer where the aircraft is
  nextLookAt: number | null   // when they next look for work under the standing rule
  leftAt?: number             // they stay on record for the books
}

export interface Base {
  ident: string
  boughtAt: number
  monthlyCostCents: number
  hasMaintenance: boolean
}

export interface Loan {
  id: string
  principalCents: number
  annualRateBps: number
  termMonths: number
  takenAt: number
  /** Worked out by amortization. Each payment posts on its due date when the clock passes it. */
  balanceCents: number
  monthlyPaymentCents?: number   // the same every month; the last payment clears what is left
  nextPaymentAt?: number         // moves later by any time Company mode is off
  paymentsMade?: number
  paidOffAt?: number
}
```

### Chart of accounts (starting set)

| Code | Account | Kind |
|---|---|---|
| 1000 | Cash | asset |
| 1500 | Aircraft at cost | asset |
| 1590 | Accumulated depreciation | asset (contra) |
| 1600 | Bases | asset |
| 2000 | Loans payable | liability |
| 3000 | Owner's capital | equity |
| 3900 | Retained earnings | equity |
| 4000 | Passenger revenue | revenue |
| 4100 | Cargo revenue | revenue |
| 4200 | Charter revenue | revenue |
| 4300 | Bush revenue | revenue |
| 4400 | Ferry revenue | revenue |
| 4900 | Gain or loss on aircraft sale | revenue |
| 5000 | Fuel | expense |
| 5100 | Landing and parking fees | expense |
| 5200 | Maintenance | expense |
| 5300 | Leases and rentals | expense |
| 5400 | Salaries | expense |
| 5500 | Interest | expense |
| 5600 | Depreciation | expense |
| 5700 | Base costs | expense |
| 5800 | Penalties | expense |

Revenue and expense accounts are never closed out with entries of their own. The balance sheet shows everything earned
and spent so far inside Retained earnings, added to whatever has been posted to 3900 directly.

Posting rules, enforced in `ledger.ts`: at least two lines, whole non-zero cents, known accounts, lines summing to zero,
and a key, memo and time. Posting a key that is already in the books changes nothing and returns the first entry, even
if the new draft differs. An entry is reversed at most once, and a reversal can't itself be reversed: to put amounts
back, post a new entry under a new key.

Cash is never stored as a separate number. It is the balance of account 1000. Every screen that shows money reads
balances from the ledger. Posting a ledger entry, and the change to the record it relates to, happen in the same SQLite
transaction.

## 6. How it works

### 6.1 Jobs

A pure generator in `src/core/company/jobs.ts`:

```ts
generateJobs(input: {
  airport: Airport
  day: number                 // UTC day number
  seed: string
  airports: Airport[]
  reputation: number
  difficulty: Difficulty
}): Job[]
```

- Jobs are generated per airport per UTC day from `hash(seed, ident, day)`. The same airport shows the same board all
  day, and nothing has to be stored until the player accepts a job.
- How many and what kind depend on the airport's size, whether it has scheduled service, runway length and surface:
  - Large and scheduled airports: more passenger and cargo work, longer distances.
  - Short or unpaved runways: bush work, small loads, higher pay per mile.
  - Ferry jobs: move an aircraft, no payload.
- Each job is checked against the destination's runway length and surface, so it can be flown in some aircraft type.
- Pay is a base rate per seat-mile or pound-mile, adjusted for job kind, how hard the destination is, how soon it is due,
  reputation and difficulty. All numbers live in one tuning file (`src/core/company/tuning.ts`).
- The board shows jobs around the aircraft's current airport and around each base.

### 6.2 Flying a job (the player)

1. **Accept** a job and assign an aircraft at the departure airport. The app checks it fits: seats, payload, range with
   reserve, runway. If it doesn't fit, it says which limit and by how much.
2. **Load payload.** In the sim, the app sets the aircraft's payload stations to match the job (passengers at a
   standard weight, plus cargo), using SimConnect `PAYLOAD STATION WEIGHT:n`. It reads the values back and reports them,
   like a restore. If the aircraft won't accept writes, the player loads it themselves and the app checks the total.
3. **Fly.** The recorder logs the flight as usual. While a job is in progress the Home screen shows the job card.
4. **Land and park at the destination.** When the recorder emits `finished`, the company checks the flight
   (`src/core/company/validate.ts`, pure):
   - The flight is `complete` (landed and parked), not interrupted.
   - It took off within 3 nm of the job's departure and parked within 3 nm of its destination.
   - It was flown in the assigned airframe.
   - Payload at takeoff was within tolerance of the job.
   - Arrived before `dueBy`.
5. **Settle.** Post the payout, fuel, fees and wear, update reputation, and show a result card with every line in plain
   words.

If a flight ends somewhere else (a diversion or a fuel stop), the job stays in progress and the next flight in the same
aircraft continues it. A job only fails when it expires or the player abandons it.

### 6.3 Costs taken from real flights

Company mode uses what the logbook already records:

| Cost | Taken from |
|---|---|
| Fuel | Fuel added between flights: this flight's `fuelStartGal` minus the same airframe's previous `fuelEndGal`, priced at the departure airport. Fuel burned is shown too. |
| Landing fee | Destination size and aircraft type |
| Engine and airframe hours | `airSimSeconds` and block time |
| Wear | `landings[].touchdownFpm`, `maxG`, `bounces`, and `stall` and `overspeed` events |
| Smooth landing bonus | Touchdown rate and bounces |

Wear is a pure function: `wear(flight, type, difficulty) -> { conditionDelta, notes[] }`. Its notes appear on the result
card, for example "Hard landing at 640 fpm: condition −3%".

### 6.4 The company clock and catching up

Company time is real UTC time. When the app opens in Company mode, and every minute while it runs, the company is worked
out from `settledThrough` up to now:

```ts
advance(state: CompanyState, now: number, rng: Rng): { state: CompanyState; entries: JournalEntry[]; log: Event[] }
```

- Pure, in `src/core/company/clock.ts`, tested with a fake clock. As built in C3 (section 6.10) it takes no random
  generator yet, because nothing it does so far is random.
- In time order: AI job departures and arrivals, salary and lease days, loan payments, monthly base costs, depreciation,
  job expiry, maintenance finishing.
- Time while Company mode is off (from `pausedAt` until it is turned back on) is skipped. Nothing is charged for it.
- The random generator is seeded from the company seed and the event, so working out the same time twice gives the same
  result.
- A long time away (weeks) is capped at a difficulty-dependent limit. Pay and costs past the limit are not charged, so
  a long break doesn't bankrupt the company.

### 6.5 AI pilots

- A hired pilot is given an aircraft and either specific jobs or a standing rule, such as "take the best job from KSAN
  that fits".
- An AI flight takes `distance / cruise + taxi allowance`. Results depend on the pilot's rating and the aircraft's
  condition: chance of delay, landing quality and wear, all seeded.
- When an AI pilot finishes, the company aircraft's `location` moves to the destination. If that aircraft is linked to an
  airframe the player flies, its Journeys snapshot position is updated too, so restore puts it where the AI left it.
  This is the one place company code writes Journeys data. It goes through the existing `AirframeStore` and is marked as
  coming from the company.
- An aircraft flown by an AI pilot can't be flown by the player until it is back and available, and the app says so.

Section 6.11 says how this was built in C4. The main difference: hired pilots only fly aircraft kept for them, so
nothing is written to Journeys data yet.

### 6.6 Maintenance

- Condition falls with wear and hours. Below a threshold (set by difficulty) the aircraft is grounded until repaired.
- Inspections are due every `inspectionEveryHours`. When one is overdue, the aircraft can't take jobs.
- Maintenance is done at a base with maintenance, or at a large airport for a higher price. It takes company time,
  during which the aircraft is `in-maintenance`.

### 6.7 Difficulty presets

| | Relaxed | Standard | Hard |
|---|---|---|---|
| Starting cash | High | Medium | Low, plus a loan |
| Pay | ×1.25 | ×1.0 | ×0.85 |
| Wear | Low | Normal | High |
| Grounded below | 20% | 35% | 50% |
| Late penalty | None | Pay reduced | Pay reduced and reputation lost |
| Catch-up limit | 3 days | 7 days | 14 days |

The preset can be changed once a week, so it isn't used to dodge one bad day.

### 6.8 Jobs and flights as built in C1

**Renting.** The company has one aircraft at a time. The player picks one of their Hangar aircraft and says which
catalog type it is; the title suggests one. It joins where the Hangar says it is parked, costs nothing until it flies,
and can be handed back when it has no job in hand. A returned aircraft stays on record.

**The board.** `generateJobs` is as section 6.1 describes, with these details:

- A board is worked out once per airport per UTC day and then kept in `company.db` for that day, so pay does not shift
  when reputation changes during the day. Older days are cleared out.
- Each job is built for one catalog type that can use the departure runway, so it is always flyable in something. The
  fit check is then run against the company's own aircraft.
- An offer closes at the end of its UTC day. A job is due a number of hours after that (sooner for urgent work), so
  one accepted late in the day is never already overdue.
- Ferry jobs have a weight of zero until there is a fleet to move.
- The board shows the airport the aircraft is at, and the home base.
- A job can't be accepted when the aircraft is elsewhere, reputation is too low, another job is in hand, or it doesn't
  fit. Each reason is shown under the job.

**One job at a time.** With one aircraft carrying one load, there is one job in hand.

**Checking a flight** (`validate.ts`), in this order:

1. Not `complete`: the job stays as it was. Costs are still charged.
2. Recording began in the air, the sim reported a crash, or `scoreFlight` found a fairness problem (slew, fuel added
   in flight, unlimited fuel, payload changed): the flight doesn't count, and the job goes back to "accepted", to be
   started again from its departure airport.
3. The job hasn't started and the flight didn't leave within 3 nm of its departure: doesn't count.
4. Load at liftoff, from `TOTAL WEIGHT` minus fuel weight, empty weight and a 170 lb pilot, is more than 10% under the
   job's load: doesn't count, and the note says both numbers. Weights the sim didn't give pass with a note.
5. Parked more than 3 nm from the destination: the job is "in progress" and the next flight continues it.
6. Otherwise it is completed. On time means the last landing was at or before `dueBy`.

**Settling** (`settle.ts`). Each charge is its own ledger entry with its own key, all posted in one transaction with
the job, the aircraft, reputation and a stored `FlightSettlement`:

| Entry | Key | Amount |
|---|---|---|
| Fuel | `flight:<id>:fuel` | Gallons added since this aircraft's last company flight, at a game price by fuel type and departure airport size. Nothing if there is no earlier company flight. |
| Landing fee | `flight:<id>:landing` | A base by airport size times the type's payload in thousands of pounds. Only where it landed at a known airport. |
| Rental | `flight:<id>:rental` | Block hours times the hourly rate. |
| Payout | `job:<id>:payout` | Pay plus a smooth-landing bonus to the job kind's revenue account, less a late penalty to Penalties. |

A flight that never left the ground, one in another aircraft, and one from before the aircraft joined are ignored.
Recording the same flight twice changes nothing. Wear waits for C3.

**Ending a job without a flight.** Giving a job up costs reputation and no money. A job still open 48 hours after it
was due fails, which costs more reputation. Time with Company mode off moves a job in hand's due time later by the
same amount.

### 6.9 Loading the aircraft, as built in C2

Sim variables, checked against the MSFS 2024 SDK's Aircraft System Variables page: `PAYLOAD STATION COUNT` (1 to 15,
read only), `PAYLOAD STATION NAME:n` (read only) and `PAYLOAD STATION WEIGHT:n` (pounds, settable), with stations
numbered from 1. The total is checked with `TOTAL WEIGHT`, `FUEL TOTAL QUANTITY WEIGHT` and `EMPTY WEIGHT`.

- **When.** Only with the sim running, the job's aircraft loaded, on the ground and standing still. Otherwise the app
  says which of those is in the way. A change in the air would count against the flight as unfair.
- **Where the load goes** (`planPayload`, pure). Stations are sorted by name into pilot, the seat beside the pilot,
  cabin seats, cargo and unknown. With no station named for the pilot, the first one is theirs.
  - The pilot's station is set to the pilot weight. That is one number the player sets on the Overview page
    (`Company.pilotLb`, 170 lb until set, 80 to 400 lb), used for every aircraft. The load check takes the same
    number off for the pilot, so the two always agree.
  - Passengers go one to a seat at 190 lb, starting beside the pilot. With more passengers than seat stations, as in
    an airliner, they are spread evenly over the cabin stations and the seat beside the pilot keeps its crew member.
  - Cargo is spread over the cargo stations; with none, over empty seats; failing that, over everything but the pilot.
  - Every other station is set to zero, so the aircraft carries the job and nothing else.
- **The report.** After the writes the app waits 0.7 s, reads every station back and shows what was asked for and
  what the sim has: set, already right, didn't take it, or no reading. It then says whether the total on board is
  enough, by the same sum and tolerance the flight check uses at liftoff.
- **The fallback.** An aircraft that ignores the writes or puts its own values back is judged on its total. If that
  is short, the app says how much to load on the sim's own weight and balance page, and "Check the load" reads the
  aircraft again without writing anything.
- **Trying an aircraft.** The Fleet page has "Try a load": a made-up number of passengers and pounds of cargo, put
  into whatever aircraft the sim has. It needs no job and posts nothing.

Nothing about loading is stored or charged. Station limits are not known to the app, so a plan can overload one
station while the total is right.

### 6.10 Fleet, the shop and loans, as built in C3

**The fleet.** Every company aircraft is flown as one of the player's Hangar aircraft, and a Hangar aircraft can be in
the fleet once. The fleet can be any size. Aircraft with no airframe, for hired pilots only, came in C4 (section 6.11). An aircraft
joins in one of three ways (`fleet.ts`):

| | Paid when it joins | After that | Letting it go |
|---|---|---|---|
| Rented | Nothing | The hourly rate for each hour flown | Free |
| Leased | The first month: 1.2% of list price | The same each 30 days, for a 12-month term and month to month after it | One more payment inside the term, free after it |
| Bought | The list price | Depreciation, upkeep and the shop | Sold to a dealer |

Buying, leasing and anything else paid on the spot needs the cash in the bank; the app says how much is short and that
a loan could cover it. Payments that fall due on their own date are taken whether or not the cash is there, so cash can
go below zero.

**Selling.** A dealer pays 85% of list price for an aircraft in perfect condition, down to 40% of that at zero
condition, less 10% for each 1,000 hours flown for the company (to a floor of half). The sale takes the aircraft and
its accumulated depreciation off the books and puts the difference to 4900, gain or loss on aircraft sale.

**Depreciation.** An owned aircraft is written down every 30 days, evenly, to 30% of its price over 120 months:
debit 5600, credit 1590. It moves no cash.

**Upkeep and wear** (`wear.ts`, applied in `settle.ts`). A flight in an owned or leased aircraft is charged the type's
hourly maintenance rate for its block time, to 5200, in place of the rental charge. The flight also takes points off
the aircraft's condition: 0.05 an hour, 1, 3 or 8 for a touchdown harder than 400, 600 or 900 fpm, 0.5 a bounce, 1 or 4
for more than 2.5 or 3.5 G, 1 for each overspeed, 0.3 for each of the first five stall warnings, and 40 for a crash,
all times 0.6, 1 or 1.5 by difficulty. Each one is a line on the flight's result card. A rented aircraft has no upkeep
and no wear: its owner looks after it.

**Grounding and inspections.** Below a condition of 20%, 35% or 50% (by difficulty) an owned or leased aircraft is
grounded, and one that has flown `inspectionEveryHours` since its last inspection is overdue. Either way it can't take
jobs, and the board says why. The player can still fly it; the company only stops giving it work.

**The shop.** At the home base at the normal price, or at any large airport for half as much again. Nowhere else,
until bases arrive in C5. An inspection costs 25 hours of the type's hourly maintenance and takes 24 hours. A repair
puts condition back to 100% for 0.04% of list price a point, and takes half an hour a point, four hours at least. The
work is paid for when it is ordered; the aircraft is `in-maintenance` and can't take jobs or be let go until
`busyUntil`, when the clock makes it available again. If the aircraft flies before then, the work is cancelled: the
payment is reversed in the ledger and the aircraft goes back to the condition and inspection hours it went in with,
before the flight's own wear. The flight's result says so.

**Loans** (`loans.ts`). The company can owe up to a limit by difficulty ($500,000, $300,000, $200,000) plus 60% of
the book value of the aircraft it owns. A loan is at least $5,000, at 6%, 8% or 10% a year by difficulty, over 12, 36
or 60 months. The payment is level: each month's interest on what is owed goes to 5500 and the rest comes off 2000.
A loan can be paid off early for what is owed, with no charge for the part-month. The Hard starting loan repays the
same way.

**The clock** (`clock.ts`). `advance(state, now)` is built now, without the AI and salary parts that C4 adds. It
takes loan payments, lease payments, depreciation and aircraft coming out of the shop in time order, and is run
before anything reads or changes the company and once a minute while the app is open in Company mode. Every entry it
posts has an idempotency key made from the record and the payment number or due date, and the entries and the records
they change are saved in one transaction.

- A month is 30 days of company time.
- Time with Company mode off is skipped: every date still to come, and every job's `dueBy`, moves later by it.
- After more than 3, 7 or 14 days away with the mode on (relaxed, standard, hard), only that much is worked out. The
  rest is skipped the same way, so a long break charges at most that many days.

**Jobs with several aircraft.** Each aircraft can have one job in hand. The board covers the home base and every
airport an aircraft is at, an offer lists which aircraft could take it now, and accepting names the aircraft when
more than one could. A finished flight counts toward the job its own aircraft holds. "Load the aircraft" loads the job
held by the aircraft in the sim.

### 6.11 Staff and hired pilots, as built in C4

**Hiring** (`ai.ts`). Four people look for work each week, drawn from the company's seed and the week, so the list
reads the same all week and is new the next. Each has a made-up name, a rating from 1 to 5 (lower ratings are more
common), hours to match, and a monthly salary set by the rating. Hiring costs nothing up front. Pay is taken every 30
days from the day they were hired, to 5400. Letting a pilot go pays them for the part of the month they worked.

**What a pilot can fly.** Every catalog type whose list price is under a limit for their rating; rating 5 flies
anything. There is no training yet.

**Aircraft for pilots.** The Fleet page can add an aircraft that is not one of the player's Hangar aircraft
(`airframeKey` is null). It is rented, leased or bought like any other, starts at the home base, and is named from the
company's callsign and a number. Only hired pilots fly these, and hired pilots fly only these. Each has at most one
pilot, and each pilot at most one aircraft.

**Sending a pilot.** Two ways:

- From the Jobs page: an offer that a pilot's aircraft could take has a "Send (pilot) in (aircraft)" button. They
  leave at once.
- The standing rule, "Finds their own work": when the pilot and aircraft are free, the clock takes the offer where the
  aircraft stands that pays best for the time it takes, among those the aircraft fits and the company's reputation
  allows. With nothing to take, they look again at midnight UTC, when the board changes.

**The flight.** It takes distance over the type's cruise speed plus 0.3 h. It may run 15% to 60% longer: the chance is
30%, less 4 points for each rating point, plus 10 points in an aircraft under 60% condition. When it lands, the clock
posts the same charges a player's flight gets: fuel at the type's burn for the time flown, at the departure airport's
price; the landing fee; rental, or upkeep and wear. The touchdown rate is drawn from a range set by the rating, and
one over the hard-landing levels wears the aircraft like the player's would. The job pays in full, less the usual late
penalty. There is no smooth-landing bonus, and a hired pilot never crashes or fails a job. The pilot then rests for
half the flight's length, an hour at least. Every draw comes from the company's seed and the job's id, so working the
same time out again gives the same result.

**What the player sees.** A job a pilot is flying shows on the Jobs page with when it lands. Its result is stored as a
`FlightSettlement` with `flownBy` set, so it appears under Recent flights like any other. Home shows only the
player's own jobs.

**Grounded away from the shop.** A pilot on the standing rule whose aircraft is grounded or due an inspection at an
airport with no shop flies it to the home base with nothing on board, for the cost of the flight and no pay. The
player then sends it to the shop. "Bring it home" on the Fleet page does the same on request.

**The clock.** `advance()` now also takes salaries, departures under the standing rule, arrivals and the end of rest,
and takes a `ClockWorld` for airports and the day's offers. Jobs in hand and staff are part of its state, so time
with the mode off, or skipped after a long absence, moves flights under way, pay days and rest later too.

## 7. Code layout

```
src/shared/company.ts            types above
src/core/company/
  ledger.ts                      post, reverse, balances, statements (pure, on an in-memory store interface)
  accounts.ts                    chart of accounts
  jobs.ts                        job board generation
  fit.ts                         does this aircraft fit this job
  validate.ts                    does this flight complete this job
  settle.ts                      what a finished flight costs and pays: the ledger entries and the result card
  wear.ts                        wear and condition from a flight, grounding, and what the shop charges
  fleet.ts                       rent, lease and buy terms, depreciation, resale, and the entries for each
  loans.ts                       level payments, borrowing room, and the entries for a loan
  clock.ts                       advance(): everything that falls due as company time passes
  ai.ts                          people to hire, salaries, and flights by hired pilots
  payload.ts                     where a job's load goes, writing it through a port, and the read-back report
  rng.ts                         seeded generator
  tuning.ts                      every number in one place
  catalog.ts                     aircraft types and title matching
  *.test.ts
src/main/company.ts              CompanyService: SQLite store, IPC, hooks into recorder output
src/main/payload.ts              payload station writes and read-back through SimConnect
src/renderer/src/company/        Company tab: Overview, Jobs, Fleet, Loans, Staff, Books, Bases
```

### Hooks into existing code

- `src/main/index.ts`, in the recorder `finished` branch: if `settings.mode === 'company'`, call
  `company.recordFlight(output.flight)` after the Journeys handling. In Journeys mode it is never called.
- `src/main/simconnect.ts`: add a payload data definition and a write method next to the existing restore writes.
- `src/main/backup.ts`: include `company.db`.
- `src/renderer/src/App.tsx`: show the Company tab and the mode badge when the mode is on.
- `src/renderer/src/Settings.tsx`: the Company mode switch, which is the only new thing shown in Journeys mode.
- `mcp/`: later, add read-only tools (`company_overview`, `job_board`) behind the existing "share with assistants"
  setting.

## 8. Milestones

| | Goal | Done when |
|---|---|---|
| **C0** | Ledger and mode switch | **Built.** Setting, setup screen, `company.db`, ledger with tests (balancing, idempotent posting, reversals). Books tab shows a balance sheet, an income statement and the ledger. |
| **C0.5** | Recorder additions | **Built, with sim checks still to do (section 10).** Section 10's new telemetry fields and the pre-movement "armed" state, with tests. Journeys mode unchanged. |
| **C1** | Jobs, flown by the player | **Built (section 6.8).** Job board, accept, fit check, check against the logged flight, payout, fuel and fees. One rented aircraft. |
| **C2** | Payload lab | **Built, with sim checks still to do (section 6.9).** Payload writes checked in the sim on the C172, the Comanche and one airliner, like the M0 restore lab. Fallback for aircraft that refuse writes. |
| **C3** | Fleet and maintenance | **Built (section 6.10).** Buy, lease, sell, wear, inspections, grounding, depreciation, loans. |
| **C4** | Staff and AI pilots | **Built (section 6.11).** Hiring, catch-up clock, AI flights moving aircraft. |
| **C5** | Bases, reputation, balancing | Bases, reputation tiers, difficulty presets, a tuning pass from playtests. |

## 9. Open questions and risks

| Item | Notes |
|---|---|
| Balancing | The biggest risk. Keep every number in `tuning.ts` and build a headless simulator (`scripts/simulate-company.ts`) that plays a month of jobs to check the money curve. |
| Payload writes on study-level aircraft | May be ignored or overwritten by the aircraft's own payload manager. Test in C2. Fall back to checking the total. |
| Matching MSFS titles to aircraft types | Titles vary by livery and developer. Start with a small built-in catalog, and let the player link an unknown aircraft to a type, with numbers taken from their airframe presets. |
| Fuel prices | No free real-world source for every airport. Use prices by airport size and region, labelled as game prices. |
| Cheating | Single player, local data. Not a goal to prevent. The checks exist so the game is fair, not to police it. |
| Old flights | Flights from before Company mode never count, even if they match a job. |

## 10. Flight recording: what Company mode needs that Journeys doesn't record yet

Checked against the recorder (`src/core/recorder.ts`), the telemetry fields (`TELEMETRY_FIELDS` in
`src/shared/logbook.ts`) and the restore catalog (`src/shared/catalog.ts`), compared with what OnAir's flight tracker
scores and checks.

### Already covered

| Item | Where |
|---|---|
| Path, altitude, ground speed, distance | Telemetry, 1 Hz |
| Sim-time block and air time, including at higher sim rates | `simSeconds`, `airSimSeconds` |
| Landing: touchdown rate, G, IAS, GS, headwind and crosswind, bounces | `LandingRecord` |
| Stall and overspeed warnings | `FlightEvent` |
| Flap and gear changes | `FlightEvent` |
| Maximum G | `maxG` |
| Total fuel at start and end | `fuelStartGal`, `fuelEndGal` |
| Teleports mid-flight | `isJump`, which ends the flight |
| No teleport between flights | `TrackingGate` |
| Sim rate and pause | `simRate`, `pauseFlags` in samples |

### Recorded, but not turned into checks

These are in every stored sample, so new checks can also be run on old flights:

| Check | From |
|---|---|
| Over 250 kt below 10,000 ft | `iasKts`, `altFt` |
| Taxi speed (over 40 kts on the ground) | `gsKts`, `onGround` |
| Bank and pitch limits | `bank`, `pitch` |
| Takeoff flaps (jets) | `flaps` at takeoff |
| Stable approach (speed and sink rate in the last 1,000 ft) | `iasKts`, `vsFpm`, `aglFt` |
| Fuel added in flight | `fuelGal` rising while airborne |
| Unlimited fuel | `fuelGal` not falling with engines running |
| Time spent at higher sim rates | `simRate` |

### Not recorded at all

| Need | Sim values to add | Notes |
|---|---|---|
| Light procedures (beacon, strobe, nav, taxi, landing) | `LIGHT BEACON`, `LIGHT STROBE`, `LIGHT NAV`, `LIGHT TAXI`, `LIGHT LANDING` | Already read for restore in `catalog.ts`. Add them to telemetry. |
| Engines started before tracking | Engine state before the aircraft moves | The recorder ignores everything before it moves. Company mode needs an "armed" state from load to engine start. |
| Negative G | Minimum `G FORCE` | Only the maximum is kept |
| Flap and gear speed limits | `FLAP SPEED EXCEEDED`, `GEAR SPEED EXCEEDED` (both confirmed in the MSFS 2024 SDK) | Can't be worked out reliably without each aircraft's limit speeds |
| 30-minute fuel reserve at landing | `ENG FUEL FLOW GPH:n`, or cruise burn from the aircraft type | Total fuel alone doesn't say how many minutes it lasts |
| Fuel per tank | `FUEL TANK … QUANTITY` | Read for restore, not logged. SPEC.md §6 lists it. |
| Payload | `PAYLOAD STATION WEIGHT:n`, `TOTAL WEIGHT` | Needed to check a job was carried (6.2) |
| Slew | `IS SLEW ACTIVE` | Not detected |
| Crash | `CRASH FLAG`, or the `Crashed` system event | A crash today looks like an interrupted flight |
| Aircraft class (piston, turboprop, jet, helicopter, glider) | `ENGINE TYPE`, `CATEGORY` | OnAir changes its rules by class |
| Night landing | `LOCAL TIME`, or sun position from position and `ZULU TIME` | Sim time differs from the real clock |
| IMC landing | `AMBIENT VISIBILITY`, `AMBIENT IN CLOUD` | |
| Engine wear (optional) | `GENERAL ENG DAMAGE PERCENT:n`, EGT or CHT, oil temperature | For wear beyond hours and landings |

### As built in C0.5

Every name below was checked against the MSFS 2024 SDK documentation (docs.flightsimulator.com, `msfs2024/retail`).

| Need | What is recorded | Where |
|---|---|---|
| Lights | `lightBeacon`, `lightStrobe`, `lightNav`, `lightTaxi`, `lightLanding` | Sample |
| Slew | `slew` from `IS SLEW ACTIVE`; real seconds in `extras.slewSeconds` | Sample, flight |
| Crash | `crashed` from the `Crashed` and `CrashReset` system events, and `crashFlag` from `CRASH FLAG`; first time in `extras.crashedAt` | Sample, flight |
| Flap and gear speed limits | `flapSpeedExceeded`, `gearSpeedExceeded` | Sample |
| Fuel reserve | `fuelFlowGph`, the sum of `ENG FUEL FLOW GPH:1` to `:4` | Sample |
| Payload | `totalWeightLb` (`TOTAL WEIGHT`) and `fuelWeightLb` (`FUEL TOTAL QUANTITY WEIGHT`) each second, `extras.emptyWeightLb` (`EMPTY WEIGHT`) once. Load carried is total less fuel less empty. | Sample, flight |
| Night and weather | `timeOfDay` (`TIME OF DAY`: 0 dawn, 1 day, 2 dusk, 3 night), `visibilityM`, `inCloud` | Sample |
| Negative G and brief spikes | `gMin`, `gMax`, `iasMaxKts`: the extremes since the previous sample, read every second sim frame. Per flight: `extras.minG`, `extras.peakG`, `extras.maxIasKts`. | Sample, flight |
| Engines started before tracking | `extras.preflight`: when the recorder armed, whether engines were already running, when one was seen to start, and whether the beacon was on then | Flight |
| Aircraft class | `extras.aircraftClass` from `ENGINE TYPE` (0 piston, 1 jet, 2 none, 3 helicopter turbine, 5 turboprop, 6 electric) and `CATEGORY` | Flight |

How it stays out of Journeys mode's way:

- The new sample fields are a second list, `OPTIONAL_TELEMETRY_FIELDS`, not additions to `TELEMETRY_FIELDS`. Every one
  is optional in the type, and missing means unknown.
- They are read by separate SimConnect requests. The main telemetry read is untouched, so a value the sim or an
  aircraft refuses can't stop a flight being logged: it is just left out of the samples.
- Everything new on a flight sits in `LogbookFlight.extras`. The fields that were there before are worked out exactly
  as before, including `maxG` (still the once-a-second figure). A crash or slew is noted, and does not end or relabel
  the flight.
- The armed state is not a new recorder output. `FlightRecorder.armedState` reports it while no flight is under way.

Not recorded yet, and why:

- **Fuel per tank.** Eleven more values in every sample for a number no check needs yet. MSFS 2024 aircraft on the
  newer fuel system also report it through different variables. Left for when something needs it.
- **Payload per station.** Belongs to C2's payload lab. The totals above are enough to check a load was carried.
- **Engine wear** (`GENERAL ENG DAMAGE PERCENT`, temperatures). Optional in this spec, and wear from hours and
  landings comes first, in C3.

Still to check in the sim: that `Crashed` fires in MSFS 2024 with crash damage on and off, that `TIME OF DAY` is
readable over SimConnect (the SDK lists it as an environment variable), and that peaks at every second sim frame cost
nothing noticeable.

### Flight checks as built

`scoreFlight(samples, aircraftClass, rules, preflight?)` returns `{ score, findings, unknown }`.

- **Fairness** findings (`slew`, `crash`, `refuel-in-flight`, `unlimited-fuel`, `payload-changed`) are always checked
  and never change the score. What they mean for a job is decided in C1.
- **Procedure** findings take their weight off a score that starts at 100: speed below 10,000 ft, taxi speed, bank,
  pitch, takeoff flaps (jets), a steep approach, beacon, strobes and landing lights, flap and gear speed, stall and
  overspeed warnings, fuel reserve at landing, and the engine start. Time at a faster sim rate is noted at no cost.
- `unknown` lists every check that couldn't be made because the flight has no record of what it needs. An unknown
  value never produces a finding.
- Every limit, duration and weight is in `tuning.ts` under `procedures`.

### Sampling rate

1 Hz is fine for procedures and paths, but a G spike or a brief overspeed between samples is missed. Keep the 1 Hz
stored track, and let the recorder also read peaks (minimum and maximum G, maximum IAS) at a higher rate.

### How to add them without disturbing Journeys mode

- New fields are recorded for both modes, in `OPTIONAL_TELEMETRY_FIELDS` (see "As built" above). They are not shown in
  Journeys mode. Old samples without them are treated as unknown, never as a failure.
- Checks are pure functions in `src/core/company/procedures.ts` over a flight's samples:
  `scoreFlight(samples, aircraftClass, rules) -> { score, findings[] }`. Each finding has a time, a plain-words message
  and a weight.
- Procedure scoring is a company setting. When it's off, only the fairness checks apply (slew, crash, in-flight refuel,
  unlimited fuel, payload).
- These additions come before C1 in the milestones.

## 11. Where the build differs from the first draft

| Milestone | Change | Why |
|---|---|---|
| C0 | `Settings.mode` is optional, and missing means Journeys mode. | An existing test builds a `Settings` object by hand. A required field would have meant editing it, and existing tests must pass unchanged. |
| C0 | The mode badge shows only in Company mode. | Sections 3 and 7 disagreed. This way the Journeys-mode header is unchanged. |
| C0 | Setup has no starting aircraft yet. | There is no fleet or aircraft catalog until C1. |
| C0 | Setup also asks for a callsign, suggested from the name. | `Company.callsign` is in the data model, and setup didn't list it. |
| C0 | The starting loan on Hard is saved as a `Loan` record and posted to Loans payable. Its repayments start with C3. | The opening books need the liability from day one. |
| C0 | The `Account` comment used codes that didn't match the chart of accounts. | The table is right: 5000 is Fuel, and there is no single "Job revenue" account. |
| C0 | No cash-flow view yet. | Section 2 lists one, and C0 only asks for the balance sheet. It fits better once money moves, in C1. |
| C0.5 | New sample fields are a separate, optional list read by separate SimConnect requests, not additions to `TELEMETRY_FIELDS`. | The main read ignores a whole record if the sim refuses one variable, so one bad name there would stop all logging. An existing test also builds a full sample by hand. |
| C0.5 | Fuel per tank, payload per station and engine wear are not recorded yet. | See section 10. |
| C0.5 | `scoreFlight` also takes the flight's `preflight`, and returns `unknown` as well as the score and findings. | The engine start happens before the first sample, and "unknown, never a failure" needs somewhere to be reported. |
| C0.5 | Aircraft class has `electric` and `unknown` as well as the five in the draft. | The SDK's `ENGINE TYPE` has an electric value, and balloons and airships fit none of the rules. |
| C0.5 | A crash is noted on the flight but does not change how it ends. | Ending it differently would change Journeys mode's logbook. C1 can treat a crashed flight as not completing a job. |
| C1 | Bush and ferry revenue have their own accounts, 4300 and 4400. | The chart had no home for two of the five job kinds, and separate accounts keep the income statement readable by kind of work. |
| C1 | `AircraftType` has `hourlyRentCents`. `CompanyAircraft` has `joinedAt` and `returnedAt`, and `location` is empty when it isn't at a known airport. | Renting needs a rate. Flights from before an aircraft joined must never count, and a returned aircraft stays in the books. |
| C1 | `seats` means passenger seats, not counting the pilot. | The fit check compares it with a job's passengers. |
| C1 | Settling is in `settle.ts`, next to `validate.ts`. | The draft named a file for checking a flight but none for working out what it costs and pays. |
| C1 | Boards are kept for the day once worked out. | Pay depends on reputation, which can change during the day, and the board has to read the same all day. |
| C1 | `dueBy` counts from the end of the offer's day, not from when it was posted. | Otherwise an urgent job accepted late in the day could already be overdue. |
| C1 | A flight with a fairness problem sends the job back to its start. | The aircraft has moved, so the leg can't simply be flown again. |
| C1 | A new type, `FlightSettlement`, is stored for every settled flight. | It is the result card, and it is what makes recording a flight twice harmless. |
| C1 | The load is checked but not written to the sim. | Payload writes are C2. Until then the player loads the aircraft in the sim. |
| C1 | Jobs are failed when the board is opened, not by a clock. | `advance()` was planned for C4. It exists since C3, but jobs are still failed this way. |
| C2 | The lab is a "Try a load" tool on the Fleet page, not a separate screen. | The Restore lab screen no longer exists, and this needs only two numbers and the same report a job's load shows. |
| C2 | Loading replaces the whole payload: stations the job doesn't use are set to zero. | Otherwise what was already on board would count toward the job. |
| C2 | The read-back and report logic is in `src/core/company/payload.ts`; `src/main/payload.ts` only adapts SimConnect to it. | So it can be tested without the sim. |
| C2 | The pilot's weight is a setting on the company, used for loading and for the load check. | A fixed 170 lb made a light pilot's job look underloaded and gave a heavy pilot some of the load for free. |
| C3 | `advance()` and the minute tick are built now, for loans, leases, depreciation and the shop. | All four fall due on dates, and C4 was where the clock was planned. C4 adds AI flights and salaries to it. |
| C3 | A month is 30 days. | Calendar months differ in length, and a fixed one keeps every due date a simple sum that shifts cleanly when time is skipped. |
| C3 | Shop work takes effect when ordered, and the aircraft is unavailable until it is done. | The money and the change to the aircraft go in one transaction, and nothing is left half-done if the app closes. |
| C3 | Rented aircraft have no wear, inspections or shop. | They are not the company's to maintain, and it keeps renting the simple way in. |
| C3 | The shop is at the home base and at large airports only. | Bases with maintenance are C5. |
| C3 | Scheduled payments can take cash below zero; nothing stops the company for it yet. | What being out of money means is a balancing question for C5. |
| C3 | The fleet has no size limit, and `JobBoard.active` is a list, one job per aircraft. | With leasing and buying there is no reason to stop at one aircraft. |
| C3 | Each aircraft is one of the player's Hangar aircraft. | Aircraft that only AI pilots fly need C4. |
| C3 | `Ownership` and `Loan` carry their own schedules (`nextPaymentAt`, `nextDepreciationAt`, `paymentsMade`). | The clock needs to know what is due next without re-reading the ledger. |

| C3 | A flight cut short by anything but a crash (`interrupted` or `ended-early`) is not settled at all. | A power cut, or the sim or PC crashing, shouldn't cost the player. A crash still counts. |
| C3 | In Company mode a finished flight can't be deleted from the logbook. | The books are built on those flights. Journeys mode is unchanged. |
| C3 | The Jobs page hides jobs no aircraft in the fleet could carry, unless the player turns that off. | A small aircraft's board was mostly work it couldn't fly. |
| C4 | Hired pilots fly only aircraft kept for them, never one linked to the player's Hangar. Nothing is written to Journeys data. | Moving a Hangar aircraft means writing a new position into its saved state, which the sim later restores. Getting that wrong could park the player's aircraft somewhere bad, so it waits for a decision. It also means the player and a pilot never want the same aircraft. |
| C4 | A pilot's type ratings are every type under a price limit for their rating. | The draft left open how a rating maps to types. This needs no per-pilot list to manage. |
| C4 | Jobs and staff are part of the clock's state, and the clock is given the day's offers. | The standing rule has to pick jobs while time is being worked out. |
| C4 | A hired pilot's result is stored as a `FlightSettlement` with `flownBy`. | So it shows with the player's own flights, and replaying it posts nothing twice. |
| C4 | Hired pilots never crash or fail a job; they are only ever late. | A loss the player had no part in isn't fun, and it keeps the first version simple. |

Still open:

- **Lights on aircraft that don't have them.** A missing beacon or landing light reads the same as one switched off.
  Until the aircraft catalog can say which lights a type has, those findings will be wrong for such aircraft.
- **Logbook size.** Each sample carries about twenty more numbers, so the logbook grows roughly twice as fast per hour
  flown, in both modes.
- **Out of money.** Loan and lease payments are taken even when cash is short, so cash can go negative with no
  consequence yet beyond not being able to buy, lease or use the shop.
- **Station limits.** The app doesn't know how much each payload station can take, so a load plan can overload one
  station while the total is right.
- **Pilots flying the player's aircraft.** Section 6.5 has a hired pilot move a Hangar aircraft and update its
  Journeys save. C4 leaves that out; see section 11.
- **The shop for pilots' aircraft.** A pilot brings a grounded aircraft home but doesn't book the shop. The player does.
- **Training.** A pilot can't be trained up to a bigger type.
- **Tuning.** Every number in `tuning.ts` is a first guess. A tuning pass comes once the mode is feature complete.
  It may take cues from how other company add-ons feel to play, but copies no product's data, formulas or names.
