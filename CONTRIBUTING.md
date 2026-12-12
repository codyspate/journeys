# Contributing to Journeys

Thanks for wanting to help. Bug reports, ideas and code are all welcome.

## Two principles every feature has to fit

1. **Journeys never puts barriers in your way.** It gives you reasons to keep flying, never rules you have to follow. No
   economy, no "you can't fly that yet", no penalties. Anything restrictive, like No teleport, is a setting the player
   chooses, and turning it off is always free.
2. **Journeys is a flight bag for the next flight, and a way to chain flights into a Journey.** A Journey is only its
   departure, its stops and its destination. The route, performance and nav log belong to the next flight, on the
   Flight plan page. Everything it works out is a suggestion the pilot can change or ignore.

**For flight simulation only.** Nothing in Journeys is for planning or flying a real aircraft, and the app says so on
every page. Keep it that way.

Carrying passengers and cargo is optional and off by default. Its rules live in `src/core/carry` and are described in
[docs/PASSENGERS_AND_CARGO.md](docs/PASSENGERS_AND_CARGO.md). It must never stop a flight, and with it off Journeys
must behave exactly as it does without it.

If you're unsure whether an idea fits, open an issue to talk it through first.

## Reporting a bug

[Open an issue](https://github.com/codyspate/journeys/issues) and include:

- what you did, what you expected, and what happened instead;
- the aircraft, if it's about saving, restoring or logging;
- a screenshot if it's about something on screen.

## Making a change

1. Fork the repository and create a branch.
2. `npm install`, then `npm run dev` to run the app.
3. Make your change. Logic belongs in `src/core` where it can be tested without the sim; add or update tests there.
   The screens are in `src/tablet`, and the same ones show in the desktop window and on the sim's tablet.
4. Check everything passes:
   ```bash
   npm run typecheck
   npm test
   ```
5. Open a pull request describing what changed and why, and how you checked it. Screenshots help for anything visual.

A few habits the codebase follows:

- **Write for players.** On-screen text should be plain and specific: say what happened and what the player can do, with
  no jargon or blame.
- **Screens have to work on the sim's tablet.** Its browser is an old one. `src/tablet/polyfills.ts` fills in some
  newer built-in functions; beyond those, keep to what browsers had in 2017, and don't use `Intl` or `localStorage`
  on the pages the tablet shows or as the script loads. In styles, don't rely on grid layout, and expect `gap`
  between flexed items to become margins. The tablet's browser can't work on a picture's pixels, and the tablet only
  talks to the desktop app, never the internet. `npm run build:efb` checks that the screens still load in a stand-in
  for that browser.
- **Never lose a player's data.** Anything that changes stored data should cope with older data, and anything destructive
  asks first.
- **Testing against the live sim:** run a second copy with `JOURNEYS_NO_SIM=1` and its own `--user-data-dir` so it can't
  touch the aircraft or flight you're flying.

## License

By contributing, you agree that your contributions are licensed under the project's
[GNU General Public License v3.0 or later](LICENSE).
