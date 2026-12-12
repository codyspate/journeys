# Passengers and cargo: Vision

Status: **built through P4**: carrying, comfort, procedures, demand, reputation and story. Tuning (P5) and cabin sound are still to come. It replaced an earlier plan for a company-management mode, which
was removed; section 9 says what was kept. Section 12 says how the build differs from this page's first draft.

## 1. The idea

Wherever you are parked, you can see who and what at that airport wants to go somewhere, take some of it along, and be
paid by how well you flew them. It is part of Journeys, not a separate mode: a reason to keep flying, never a gate.

It borrows on purpose:

- **From Journeys:** you choose where to go, in any aircraft, and nothing blocks you.
- **From the old passenger add-ons:** the people in the back react to the flight, and the result is a graded report.
- **From the lighter career add-ons:** more flying, less management. No fleet, staff, leases or loans.
- **Its own part:** the people you carry have a reason to travel, and become part of the Journey's story.

Nothing is copied from another product: no data, formulas, names or assets.

## 2. Principles

1. **Nothing ever stops you flying.** Money can go below zero. Reputation changes what is on offer, never whether you
   may fly.
2. **Off until asked for.** One setting, "Carry passengers and cargo", off by default. With it off, Journeys behaves
   exactly as it does today.
3. **The world doesn't bend to your plan.** What is on offer comes from the place, not from where your Journey goes.
4. **Reputation is what matters.** Money is kept as a record and a challenge, not as something to spend.
5. **Every number is explained.** The report says in plain words what raised or lowered the fare.

## 3. How it plays

1. **Parked, you open Passengers and cargo, under More.** Its Offers tab lists today's people and cargo at this
   airport, each with where they are going, what they weigh, the fare, why they are traveling, and how far that is
   from your Journey's next stop. A map with the list draws a line to each destination. Picking an offer shows it in
   full, with the button to take it along.
2. **You take what suits you.** Several parties can share the aircraft while seats and payload allow.
3. **You load.** On the Aboard tab, the app sets the weights in the sim, or you load in the sim and the app checks.
4. **You fly.** A small, quiet reading on the Map page shows how the cabin is doing.
5. **You park.** Each party on board either has arrived, or you choose: carry on with them, or let them off here.
6. **The report.** On the Flights tab, line by line: comfort, timeliness, what was deducted and why, the fare paid,
   the flight's costs, and what it did to your reputation here. The Books tab keeps the money behind it.

## 4. Who wants to go where

Offers are drawn from each airport's surroundings with a seeded generator, so a day's list reads the same all day.

- **People travel toward bigger places and back.** From a strip, most want the nearest town with services. From a hub,
  they fan out in every direction.
- **Demand falls with distance and rises with the size of both ends.** Village to village far apart is rare. Village
  to regional hub is common.
- **Cargo flows against people.** Supplies go out from hubs to remote strips. Produce, fish and mail come back.
- **Your Journey is not an input.** The list only shows, honestly, how far each offer is from your way. Some days
  nothing is going your way.

Two things soften that without cheating:

- **Part-way rides.** Someone heading for a far city will often accept a ride to a hub on their way, for a share of
  the fare.
- **Being known.** A good name in an area brings more and better offers there (section 7).

## 5. Comfort and the fare

Each party has a comfort score from 0 to 100 that moves during the flight. The fare paid is the agreed fare scaled by
comfort and timeliness. It can fall to nothing and can rise a little above the agreed fare for a very good flight. It
never goes below zero.

- **People mind:** steep bank, abrupt pitch, G, fast climbs and descents in an unpressurized cabin, hard braking, fast
  taxi, the touchdown, bounces, and arriving later than promised.
- **Cargo mostly doesn't mind,** except by kind: fragile freight minds G and the landing, perishables mind time,
  livestock minds both.
- **Kinds of traveler** weigh things differently: a nervous flyer, a sightseer who wants it low and slow, someone
  with a connection to make, a medical trip that must be smooth and quick.

Journeys already records nearly all of this. The new work is scoring it as the flight goes and explaining it well.

**Procedure lines.** The report also has a line for each thing done or missed that the recorder can tell: lights for
the phase of flight, flaps and gear inside their speed limits, speed under 10,000 ft, the seatbelt sign, and so on.

- **Only what applies to that aircraft counts.** A light aircraft with no seatbelt sign is never marked down for one,
  and fixed gear is never marked down for gear speed.
- **When the app can't tell whether the aircraft has something, it doesn't count.** A light that reads as off on an
  aircraft that may not have one is left out of the report, not held against the pilot.
- Each check says what it looked at, so a line the player disagrees with can be understood.

## 6. When it goes wrong

| What happened | Fare | Reputation |
|---|---|---|
| Delivered where they were going | Scaled by comfort and timeliness | Up, more for a good flight |
| Let off at a nearby airport they can travel on from | Reduced | Unchanged |
| Let off anywhere else, or stranded somewhere with no way onward, such as a grass strip | None | Down |
| Accepted and never flown | None | Down |
| A crash | None: the flight never happened | Unchanged |
| Slew or a teleport with them on board | None: the flight doesn't count | Unchanged |

- **Nearby** means close to where they were going compared with the length of the trip. The exact distance is tuning.
- **A way onward** means the airport is at least a regular field with services, or is no smaller than the one they
  were heading for.
- **A crash, or a flight cut short** by a power cut or the sim closing, is treated as never flown. Nothing is paid,
  charged or lost. The aircraft and everyone on board are back at the airport they left from, still waiting to go.
- A stop on the way is fine. Nobody is let off unless you say so.

## 7. Reputation

Reputation belongs to places. Each delivery, good or bad, is remembered at the airports involved and counts for less
the further away you are, so you become known around where you fly rather than everywhere at once.

- **What it does:** more offers, better fares, longer trips, and cargo that needs trust, such as fragile, urgent or
  medical loads.
- **What it never does:** take the basic offers away. An unknown or disliked pilot still finds people to carry.

## 8. Money

Kept as a record, with nothing to buy for now.

- **In:** fares.
- **Out:** fuel bought, at the price where it was added, and landing fees. Both are already worked out from real
  flights.
- **Per Journey:** each Journey shows what it earned and what it cost, so "did this trip pay its way" is the challenge.
- **Overall:** a running balance that may be negative. It is derived from the ledger, never stored on its own.

## 9. What was kept from the company plan

**Kept:** the ledger and its rules (integer cents, double entry, idempotent postings), the seeded generator, the
offer board and its daily cache, fitting a load to an aircraft, payload loading and read-back, the flight checks, fuel
and landing fees, and the rule that a cut-short flight never counts.

**Removed:** the app-wide mode switch and its forced settings, company setup, renting, leasing and buying, wear, the
shop, depreciation, loans, the company clock, and hired pilots. The code is gone and lives only in the repository's
history. A `company.db` left in a profile by an earlier build is never opened and never deleted.

**Changed:** deleting a flight is blocked only when it carried a paid load. Deleting any other flight also takes its
fuel and landing fee back out of the record, with reversing entries.

## 10. Order of work

P1 to P4 are built.

| | Goal | Done when |
|---|---|---|
| **P1** | Carry and be paid, inside Journeys | The setting, the offers for any parked aircraft, taking several parties, loading, the outcomes in section 6, fares and costs in the ledger, a Journey's account. |
| **P2** | Comfort and procedures | A live comfort score per party, the kinds of traveler and cargo, procedure lines for what applies to the aircraft, and the line-by-line report. |
| **P3** | Demand and reputation | Offers drawn from likely travel and shipping, part-way rides, and reputation by place. |
| **P4** | Story | Each party's reason for traveling, and who was carried written into the logbook and the Journey. |
| **P5** | Tuning | A pass over every number, from play. |
| Later | Cabin sound | Reactions tied to comfort and the landing. Waits on finding audio that can be used. |

## 11. Open questions

- **How the app knows how far an aircraft goes and what runway it needs.** Seats and load are read from the sim
  (section 12). Range and runway still come from a short list of kinds, guessed from the aircraft's name.
- **Whether reputation should also have one overall figure,** to show at a glance.
- **What money might be for later.** Nothing yet, by choice.

## 12. How it was built

Where the code is: rules in `src/core/carry` (every number in `tuning.ts`), storage and wiring in `src/main/carry.ts`,
screens in `src/tablet/carry.tsx`. It keeps its own file, `carrying.db`, which backups include.

The screens are one page, Passengers and cargo, under More in the desktop window, with four tabs: Offers, Aboard,
Flights and Books. With carrying on, the Map page also carries a card with the cabin reading in flight, the latest
report, and who is with you. The tablet in the sim shows only the cabin reading, on its Map page; taking, loading and
letting off are done in the desktop window.

Choices made while building, each small and easy to change:

- **Seats and load are read from the sim** whenever the aircraft is loaded and standing on the ground, and kept for
  that Hangar aircraft. Seats are the payload stations named as seats, counting the one beside the pilot. Load is what
  is left under `MAX GROSS WEIGHT` after `EMPTY WEIGHT`, the fuel on board and the pilot, and no more than
  `MAX ZERO FUEL WEIGHT` allows where there is one. So more fuel means less load. Where station names don't say, as in
  an airliner whose cabin is a few stations, seats come from the kind of aircraft. An aircraft of no known kind can be
  offered for once it has been read, with range and runway left to the pilot. Until an aircraft has been read, the
  kind's own figures are used.

- **A party's destination can be added to the Journey, and only when asked.** A party waiting with the aircraft has a
  button that adds where they are going as a stop on the Journey leaving from there, placed where it adds the least
  distance. Taking a party never changes a Journey by itself.

- **Comfort starts at 95, not 100.** Otherwise every uneventful flight would earn the bonus. A gentle touchdown lifts
  it, and the 5% bonus needs 97.
- **What an aircraft has is told from the flight itself.** A light counts only if it was seen on at some point, flap
  speeds only if the flaps moved, gear speed only if the gear came up, the seatbelt sign only if it was seen on
  (`CABIN SEATBELTS ALERT SWITCH`, which many add-on aircraft never set). Anything else is left out, and the report says
  how many checks were.
- **Procedures move reputation, not the fare.** A flight flown by the book adds to what a delivery does for your name.
- **Changing your mind is free for ten minutes** after taking a party. After that, sending away a party that was never
  flown costs reputation there.
- **A party waits 48 hours past its due time,** then gives up, which counts as never flown.
- **Fuel and landing fees are recorded for every flight** made with carrying on, with or without anyone aboard. An
  aircraft whose kind isn't known is charged the landing fee for a light one.
- **A crash can't move the aircraft in the sim.** The app puts the parties back where they left from and leaves the
  flight out of the record; the Hangar's Restore puts the aircraft back.
- **The balance sheet isn't shown.** With nothing owned or owed it would only repeat the balance.
- **Reputation is 0 to 100 and starts at 20** everywhere. Fragile freight needs 30 and medical trips 35.
