<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/offcut-logo-on-dark.svg">
    <img src="assets/brand/offcut-logo.svg" alt="Offcut" width="260">
  </picture>
</p>

<p align="center"><b>One long video in, a week of clips out.</b><br>Offcut finds strong moments in your podcast, webinar or talk, cuts them to vertical and burns in captions, ready for you to review and post on TikTok, Reels and Shorts. It uses your own OpenAI key (or a captions file you already have) and runs on your own computer or server.</p>

<p align="center">
  <a href="https://amancollective.github.io/offcut/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#how-it-works">How it works</a>
</p>

![Offcut showing a made-up hour-long episode with three suggested clips, and one clip in a vertical preview with bold captions and the show's handle.](docs/example.png)

## What it does

Turning one recording into short clips means scrubbing for moments, cutting, reframing and typing captions. Offcut makes the first cut, and you stay the editor.

- **Transcript.** Transcribe a video with your OpenAI key, or add the SRT or VTT captions file you already have (from YouTube, Zoom, Descript and so on). With a captions file, Offcut needs no key at all.
- **Suggested clips.** Offcut reads the transcript and suggests moments that work on their own: a hook, a story, a quote, a tip. Or click lines in the transcript to make a clip yourself.
- **Vertical with captions.** Each clip is 1080 by 1920 with captions burned in, in a Bold, Boxed or Minimal style, with your accent colour and your handle at the top. Fill the screen and choose where to crop, or show the whole picture on a blurred background.
- **Easy fixes.** Trim a clip by half a second, change the crop, fix a word in the captions, then render it.
- **Download.** An MP4 for each clip, plus its captions as an SRT file if you'd rather add them in another app.
- **Podcasts too.** A sound-only file (MP3, M4A, WAV) makes clips with captions on a plain background.

[Try the demo](https://amancollective.github.io/offcut/app/) with a made-up episode. Nothing is sent anywhere in the demo.

**Offcut suggests; you decide.** Check each clip, and its captions, before you post it. Suggestions can miss context, and transcripts can mishear names.

## Install it

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Paste your OpenAI key when Render asks for `OFFCUT_OPENAI_KEY` (or leave it empty and enter it in **Settings** later). Videos are kept on a disk, which needs one of Render's paid plans; rendering video needs a bigger server than a small website does. Sign in with the `OFFCUT_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t offcut .
docker run -d -p 8080:8080 -v offcut-data:/data \
  -e OFFCUT_PASSWORD='choose-a-long-password' \
  offcut
```

**On your own computer:** you need [Node.js](https://nodejs.org) 22 or newer and [ffmpeg](https://ffmpeg.org/download.html) (on a Mac with Homebrew: `brew install ffmpeg`).

```bash
git clone https://github.com/amancollective/offcut.git
cd offcut
npm start
```

Open [http://localhost:8080](http://localhost:8080) and add a video. Rendering is quickest on your own computer.

### Your OpenAI key

You need one only to transcribe or to have clips suggested. Get one at [platform.openai.com](https://platform.openai.com) and check OpenAI's site for prices. In **Settings**:

- **Model for transcribing:** `whisper-1`, which gives the word timings that captions need.
- **Model for suggesting clips:** any OpenAI chat model that supports structured outputs, such as `gpt-4o-mini`.
- **Monthly limits:** Offcut stops at the transcribing minutes (600 to start with) and suggestion runs (60) you set, so a mistake can't run up a bill.

Only the sound is sent to OpenAI to transcribe, in pieces of 20 minutes, and only the transcript's text is sent to suggest clips. Your video stays on your server.

## How it works

1. **Upload** a video or audio file (MP4, MOV, WebM, MKV, MP3, M4A or WAV). Uploads up to 4 GB work to start with; change that in **Settings**.
2. **Transcript.** Offcut takes the sound out with ffmpeg and sends it to OpenAI, or reads your captions file.
3. **Clips.** The suggesting model reads the transcript with times, and picks 3, 5 or 8 moments between 20 and 60 seconds long. Offcut lines each clip up with the start and end of a sentence and skips any that overlap a clip you already have.
4. **Edit and render.** ffmpeg cuts the clip, frames it at 9:16 and burns in the captions. Rendering runs one clip at a time.

Offcut doesn't yet follow whoever is speaking: in **Fill the screen**, you choose where to crop, and the crop stays there for the clip.

## Settings

| Setting | What it does |
| --- | --- |
| `OFFCUT_PASSWORD` | The password. Needed on any server. Without it, Offcut only answers on the computer it runs on. |
| `OFFCUT_OPENAI_KEY` | Optional. Your OpenAI key, instead of entering it in the app. |
| `OFFCUT_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `OFFCUT_DATA_DIR` | Where videos, clips and settings are kept. Default `./data`. |
| `OFFCUT_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

The OpenAI key is kept in `config.json` in the data folder, readable only by the account running Offcut, and is never sent to the browser.

## Making changes

```bash
npm test     # captions, uploading, transcribing and suggesting (pretend OpenAI), rendering and sign-in
```

The tests need ffmpeg and make their own short test videos. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Offcut is made by **Aman Dudeja**. If you'd like it set up for your show, or a fractional CFO to look at the numbers behind your business, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Offcut is released under the [GNU Affero General Public Licence v3.0](LICENSE). You can use it and change it for free. If you change it and offer it to other people as a hosted service, you must share your changes under the same licence. We chose the AGPL so a clipping tool that others might run as a paid service stays open for the people using it.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)); the caption font in `assets/fonts` is a bold cut of Rubik, under the same licence and renamed so it isn't mistaken for the original. The episode in the demo is made up. OpenAI, TikTok, Instagram Reels and YouTube Shorts are trademarks of their owners, and Offcut isn't connected with them. The Offcut name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially from people clipping real shows. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
