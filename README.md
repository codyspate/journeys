# Journeys EFB

**A free electronic flight bag for Microsoft Flight Simulator 2024, with multi-flight Journeys that give you a reason to keep
flying.**

No economy, no career ladder, no grind. Journeys plans and flies your next flight the way the EFB apps pilots use do: a
moving map, a flight plan with a route and a nav log, airport pages and weather. Its own idea sits on top: pick somewhere
you want to go, and it becomes a Journey you fly one flight at a time, over as many evenings as you like. It remembers
where you left each aircraft, logs every flight, and never tells you what you can't do.

**For flight simulation only.** Nothing in Journeys is for planning or flying a real aircraft. Its maps, airspace,
weather and numbers are not checked for real-world use.

![The Map page: the route over shaded terrain with radar and airspace, an airport tapped for its details, and the flight from the side](docs/images/map.png)

## What it does

- **One set of pages, on your desktop and in the cockpit.** Map, Flight plan, Airports, Flights, Logbook and More. The
  same pages show in the Journeys window and, if you turn it on, on the tablet in your aircraft in the sim.
- **Picks up where you left off.** Park an aircraft and Journeys remembers where it is, its fuel and its switches. Load it
  again tomorrow and it offers to put everything back.
- **Chains flights into a Journey.** "San Diego to Boston in the Comanche" becomes a departure, a few stops and a
  destination that fit your aircraft's range and how long you like to fly. Stop early, go further, add, change or remove
  a stop: the rest re-plans around what you actually did. Optionally keep flights under a ceiling, limit water crossings,
  or skip high airports.
- **A flight plan for the next flight.** Autoroute works out a route VOR to VOR, over low or high airways, by RNAV
  waypoints, or direct, and you can add, move and remove waypoints by hand. Set the cruise altitude, true airspeed, fuel
  on board, people, cargo, departure time and an alternate, or tap **Sync from aircraft** to read fuel and payload from
  the aircraft you have loaded. A nav log gives course, heading, distance, time and fuel to each waypoint and to towns
  and airports along the way, and a Warnings tab says what is worth a second look. Nothing is enforced.
- **Sends the route to your avionics.** From the tablet in the sim, **Send to avionics** hands the route and cruise
  altitude to the aircraft's GPS or flight computer. Some aircraft's avionics don't take routes this way.
- **A moving map.** Tap an airport, a station or a piece of airspace for its details. Fly Direct To anywhere, list the
  nearest airports, measure with a ruler, and turn the map track up. Radar, airspace, terrain and airports can each be
  switched on and off. A split screen under the map shows the flight plan, the flight from the side with terrain,
  airspace and winds, the next waypoint, or the top of descent and the weather where you are.
- **Airport pages.** Info, runways with the likely one for the wind, frequencies read from the sim, the current weather
  report (METAR) and forecast (TAF), and the weather along your route. The weather is real-world; it matches the sim
  when the sim uses live weather.
- **A scratchpad.** Pads to type or sketch a clearance, the ATIS or anything else on.
- **Logs every flight.** Path, times, fuel and landing rate. See any flight on a map with its altitude, height above
  ground and speed along the way, add notes, and screenshots taken during a flight are added automatically. An Atlas
  shows everywhere you have flown, and the Hangar has a map for each aircraft.
- **An optional pause before top of descent,** so you have time to brief the approach.
- **Passengers and cargo, if you want them.** Turn it on and wherever you park there are people and cargo to carry, paid
  by how well you flew them. It never stops you flying. See [docs/PASSENGERS_AND_CARGO.md](docs/PASSENGERS_AND_CARGO.md).
- **Look in from your phone, if you want.** Turn it on in Settings and any phone or computer on your home network can open
  Journeys in a browser to check on a flight from another room. There is no code, so leave it off on a network you share.
- **Works with AI assistants, if you want.** An optional, read-only connection lets apps like Claude Desktop answer "what am
  I flying over?" from your actual flight.

![The Flight plan page: a route over airways from Guanajuato to Texas, listed by airway](docs/images/flight-plan.png)

Everything stays on your computer. There are no accounts, and Journeys only connects to the internet for the map's
terrain and radar pictures, updates and, unless you turn it off, weather. Weather is asked for by a rounded position,
never your exact one.

## Getting started

### 1. Install

1. Download the latest **`Journeys-Setup-x.y.z.exe`** from the [Releases page](https://github.com/codyspate/journeys/releases).
2. Run it. Journeys installs for your Windows user only (no admin needed) and opens.
3. **If Windows shows "Windows protected your PC":** click **More info**, then **Run anyway**. This appears because the
   installer isn't code-signed (see [Code signing policy](#code-signing-policy)).

Journeys updates itself: when a new version is out, it downloads quietly and offers to restart. It never restarts in the
middle of a flight.

### 2. Fly

1. Start Microsoft Flight Simulator 2024 and load a flight. Journeys connects on its own; the top-left corner changes
   from **Waiting for the sim** to **On the ground**.
2. **Plan a Journey:** open **Flights**. Pick where you're starting and where you want to end up, choose your aircraft's
   starting numbers (a few presets are included), and press **Plan it**. Journeys suggests the stops. Later, the
   **Journeys** button on the Flights page is where you plan another one or change this one's stops.
3. **Plan the next flight:** press **Flight Plan** on the Flights page. Use **Autoroute** or **Edit** for the route, and
   the **PERF** tab for altitude, fuel and who is aboard.
4. **Fly it.** Press **Start Flight** for the Map page and take off from the departure airport. Journeys records the
   flight automatically, no buttons to press.
5. **Land and park** (stop, then set the parking brake or shut down). The flight is logged and ticked off, and the rest
   of the Journey re-plans from wherever you actually landed. Your aircraft is saved where you left it.
6. **Next time,** open Journeys first. The Map page shows your next flight and whether your aircraft is ready for it. If
   it isn't where you left it, Journeys offers to put it back.

### 3. Journeys on the tablet in your cockpit

1. The first time it runs, Journeys copies its tablet app into the sim's Community folder and keeps it current from then
   on. To leave it out, open **More**, then **Settings**, and turn off **Install Journeys on the sim's tablet**.
2. The sim finds new tablet apps as it starts. If it was running when you installed Journeys, restart it once. Journeys
   then appears as an app on the tablet in your aircraft.
3. Keep Journeys running on your computer while you fly: the tablet gets everything it shows from it.

The tablet shows the Map, Flight plan, Airports, Flights and Scratchpad pages, your latest flights and your aircraft.
Planning a Journey, the full Logbook, the Hangar and Passengers and cargo are in the Journeys window.

### Good to know

- **"No teleport" is on by default.** A flight is only logged if the aircraft takes off from where it last landed, so each
  aircraft's map is one continuous journey. Load it somewhere else and Journeys simply doesn't log that flight, and tells
  you why. Turn this off in **Settings** if you'd rather log everything.
- **Airways and RNAV routes use the sim's own navigation data.** Journeys reads the sim's waypoints the first time it sees
  the sim running, and the airways near a flight the first time you route there, and keeps them on your computer. This
  part needs Microsoft Flight Simulator 2024. VOR to VOR and Direct work without it.
- **Your data** lives in `%APPDATA%\journeys`. **Settings → Data → Back up now** copies all of it into one folder.
  Updating or uninstalling never deletes it.
- **Restoring an aircraft** works best with standard aircraft and the A2A Comanche. Some study-level aircraft keep their own
  state, and a few switches may not come back. Journeys tells you exactly what did and didn't restore.

### Troubleshooting

- **Stuck on "Waiting for the sim":** make sure MSFS 2024 is running and a flight is loaded (not just the main menu).
  Journeys retries every few seconds.
- **The map has no terrain or radar:** those pictures come from the internet; check your connection or firewall.
  Borders, water, roads, airports and airspace are built in and draw without it.
- **Journeys isn't on the sim's tablet:** the sim reads add-ons as it starts, so restart the sim once after installing Journeys.
  The Status line under the setting in Settings says if Journeys couldn't find the sim's Community folder.
- **The tablet says "Desktop app not answering":** start Journeys on your computer and leave it running.
- **Something else:** [open an issue](https://github.com/codyspate/journeys/issues) with what you did and what happened.
  A screenshot helps.

## Developing

Journeys is an [Electron](https://www.electronjs.org/) app written in TypeScript with React. You need **Windows**,
**[Node.js 24](https://nodejs.org/)** and **[Git](https://git-scm.com/)**. MSFS 2024 is only needed to try things against
the real sim; almost everything is covered by tests that run without it.

```bash
git clone https://github.com/codyspate/journeys.git
cd journeys
npm install
npm run dev        # start the app with hot reload
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app; changes to the screens reload instantly |
| `npm test` | Runs the unit tests (no sim needed) |
| `npm run typecheck` | Checks types across the whole project |
| `npm run build:efb` | Builds the tablet app for the sim into `out/efb/journeys-efb`, after checking the screens load in a stand-in for the sim's older browser |
| `npm run dist` | Builds the Windows installer into `release/` without publishing it |

Set `JOURNEYS_NO_SIM=1` to run a copy that never connects to the sim, handy for working on the app while you fly in
another copy.

While developing, the **Install Journeys on the sim's tablet** setting copies the tablet app from `out/efb`, so run
`npm run build:efb` first. Journeys copies a new build over when it starts, and the sim picks it up the next time the
sim starts.

### How the code is laid out

| Folder | What's in it |
| --- | --- |
| `src/core` | The heart of the app, with no Electron or sim dependency: the Journey planner, routes over the sim's navigation data, flight recorder, aircraft save and restore, terrain, top-of-descent, and the passengers and cargo rules in `src/core/carry`. Unit-tested against fakes. **Start here.** |
| `src/main` | Electron's main process: the SimConnect connection, reading the sim's navigation data, SQLite storage, weather, backups, updates, installing the tablet app, the local connection the sim's tablet talks to, and the local endpoint for AI assistants. |
| `src/tablet` | The screens (React): every page, shown in the desktop window and on the sim's tablet. The shell is `app.tsx`. The map is drawn here from scratch, so it runs in the sim's older browser. |
| `src/renderer` | The desktop window's entry point, which mounts the screens from `src/tablet`, and a few helpers they share. |
| `efb` | The app the sim's tablet loads: a small shell that mounts the screens and hands routes to the avionics, and the script that packages it for the sim's Community folder. |
| `src/shared` | Types shared by both sides. |
| `src/preload` | The bridge between the screens and the main process. |
| `mcp` | The MCP server that AI apps start to read your flights. |
| `scripts` | Rebuild the airport, VOR, town, terrain, map and airspace data from their public sources. |
| `resources` | The bundled airport and runway list, VOR list, town list, terrain grid, map lines and airspace. |
| `docs/SPEC.md` | The product spec: what Journeys is for and why. |

### Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose changes, and the two principles every
feature has to fit.

### Releasing

Releases are built by GitHub Actions. Set `version` in `package.json`, commit, then push a matching tag:

```bash
git tag v0.2.0
git push origin v0.2.0
```

The workflow tests, builds and publishes the installer, and installed copies update themselves.

Sites that host every download themselves, such as Flightsim.to, get their own build: `npm run dist:flightsim` writes
`release/flightsim/Journeys EFB x.y.z Setup.exe`. That copy never downloads an update. It only says when a newer version
is out and where to get it. Put the listing's address in `flightsimListing` in `package.json` and the notice gets a
button that opens it.

## Data and credits

- Airports, runways, VORs and NDBs: [OurAirports](https://ourairports.com/data/) (public domain). Rebuild with
  `scripts/build-airports.mjs` and `scripts/build-navaids.mjs`.
- Town names on the map and for nav log checkpoints: [GeoNames](https://www.geonames.org/) `cities5000`, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); trimmed to name, position, population and country. Rebuild with
  `scripts/build-places.mjs`.
- Terrain heights for planning: [GMTED2010](https://www.usgs.gov/coastal-changes-and-impacts/gmted2010) maximum
  elevation, USGS (public domain). Coastlines and lakes: [Natural Earth](https://www.naturalearthdata.com/) (public
  domain). Rebuild with `scripts/build-terrain.py`.
- Maps: Journeys draws its own. Borders, lakes, rivers and main roads are made with
  [Natural Earth](https://www.naturalearthdata.com/) (public domain); rebuild with `scripts/build-basemap.mjs`. The
  shaded ground comes from [Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) (Mapzen,
  hosted on AWS), free to use with credit, fetched as you look at the map. Its sources: ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691 and 1542736. Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017. Austria terrain data © offene Daten Österreichs, Digitales Geländemodell (DGM) Österreich. Canada terrain data contains information licensed under the Open Government Licence, Canada. Europe terrain data produced using Copernicus data and information funded by the European Union, EU-DEM layers. Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration. Mexico terrain data source: INEGI, Continental relief, 2016. New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved). Norway terrain data © Kartverket. United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved. United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.
- Airspace: [openAIP](https://www.openaip.net/), licensed under
  [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/): free to use with credit, not for commercial use.
  That fits because Journeys is free and non-commercial. Rebuild with `scripts/build-airspace.mjs`.
- Radar: weather data by [RainViewer](https://www.rainviewer.com/), from its free API, fetched while real-world weather
  is on.
- VATSIM mode: who is controlling comes from [VATSIM](https://vatsim.net/)'s public list of who is online, read about
  once a minute while the setting is on. The outlines of their airspace come from the
  [VATSpy Data Project](https://github.com/vatsimnetwork/vatspy-data-project) and the
  [SimAware TRACON Project](https://github.com/vatsimnetwork/simaware-tracon-project), both licensed under
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Journeys fetches those files unchanged into its own
  folder and doesn't ship them. Journeys is not part of or endorsed by VATSIM.
- Airport weather reports and forecasts: the [Aviation Weather Center](https://aviationweather.gov/) of the US National
  Weather Service (public domain). Winds aloft: [Weather data by Open-Meteo.com](https://open-meteo.com/), licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), under its free terms for non-commercial use.
- Waypoints, airways and airport frequencies: your own copy of Microsoft Flight Simulator 2024. Journeys reads them from
  the running sim and keeps them on your computer. None of it is shipped with Journeys.
- Sim connection: [node-simconnect](https://github.com/EvenAR/node-simconnect) (LGPL-3.0). The tablet app uses
  Microsoft's `@microsoft/msfs-efb-api` and `@microsoft/msfs-sdk` (MIT).

Microsoft Flight Simulator is a trademark of Microsoft. Journeys isn't affiliated with or endorsed by Microsoft.

## Code signing policy

Journeys releases aren't code-signed, which costs money a free hobby project doesn't have. Windows SmartScreen will warn
the first time you run the installer; click **More info**, then **Run anyway**.

Every installer is built by [GitHub Actions](https://github.com/codyspate/journeys/actions) straight from the source in
this repository, never on someone's own computer, and published on the
[Releases page](https://github.com/codyspate/journeys/releases). Only download Journeys from there.

## License

Copyright © 2026 Cody Spate.

Journeys is free software: you can redistribute it and/or modify it under the terms of the
[GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at
your option) any later version. It comes with no warranty.
