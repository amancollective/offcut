# Contributing to Offcut

Thanks for helping. Offcut cuts other people's words into short clips. Changes that keep the person reviewing in charge (suggestions they choose from, captions they can fix) are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Offcut uses only what comes with Node. It needs ffmpeg on the same computer to read and cut video.

```bash
npm run dev     # the app at http://localhost:8080
npm test        # run the tests (they use a pretend OpenAI)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the app, its API, video playback and downloads. |
| `src/openai.js` | Transcribes audio and suggests clips with your OpenAI key. |
| `src/captions.js` | Reads SRT and VTT captions, groups words into caption lines and writes the burned-in captions. |
| `src/video.js` | Reads, splits and cuts video with ffmpeg, and renders vertical clips. |
| `src/store.js` | Videos, transcripts, clips and settings, kept in the data folder. |
| `site/app/` | The app: upload, transcript, suggested clips, editing and export. Also the demo. |
| `test/` | Tests using Node's built-in test runner, ffmpeg and a pretend OpenAI. |

## Guidelines

- **Suggestions, not decisions.** Offcut suggests clips; a person chooses, trims and fixes captions before anything is exported.
- **Your key, your limit.** Calls to OpenAI use the owner's key and stop at the monthly limit.
- **No dependencies.** The server uses only Node, plus ffmpeg for video; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
