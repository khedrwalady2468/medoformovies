# MedoForMovies

A movie catalog with synchronized watch-party rooms. Web app and Android app, built on Cloudflare Workers, Durable Objects and D1.

> **Status: under construction.** The app is still being built and is not published yet. Features and structure will change.

## What it is

MedoForMovies is a place to browse a movie catalog, keep your own library, and watch together: someone opens a watch-party room, shares the link, and everyone's playback stays in sync with a chat next to the player.

Movie data comes from the Internet Archive and TMDB.

## Architecture

| Piece | Role |
| --- | --- |
| Cloudflare Pages | Static web frontend |
| Cloudflare Worker | API for the catalog, search and library |
| Durable Object | One instance per watch-party room: playback sync and chat |
| D1 | Database behind the app |

The Android app is a Capacitor shell around the same web app, so one codebase serves both.

## Features

- Movie catalog with search
- Personal library
- Watch alone
- Watch party: share a room link, synchronized playback, chat inside the room
- Web app, plus an Android app built with Capacitor

## Running locally

The code is still developed locally and is not in this repo yet; these are the intended steps once it is.

Requirements: Node.js, a Cloudflare account, and Wrangler.

1. `npm install`
2. Create the local D1 database and apply the schema with Wrangler.
3. Run the Worker locally with `npx wrangler dev`.
4. Run the Pages site locally with `npx wrangler pages dev`.
5. For Android: `npx cap sync android`, then build from Android Studio.

## License

TBD.
