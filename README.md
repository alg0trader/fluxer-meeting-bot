# fluxer-meeting-bot

A self-hosted [Fluxer](https://fluxer.app) bot that transcribes a voice channel and posts meeting notes.

- Captions appear in the text channel as people talk, labelled by speaker.
- When the meeting ends you get an AI summary (key points, decisions, action items) with the full transcript attached.
- Speech-to-text runs locally on the CPU with Whisper. Only the text transcript goes to Anthropic, and only if you set an API key.
- Audio is written to disk one sentence at a time and deleted once transcribed. If the bot restarts mid-meeting, it posts the notes for what it had recorded.

## Setup

1. Create a bot on your Fluxer instance and copy its token. Invite it with permission to view channels, send messages, attach files and connect to voice.
2. Configure it:
   ```bash
   cp .env.example .env && chmod 600 .env
   # set FLUXER_INSTANCE_URL, FLUXER_BOT_TOKEN and, for summaries, ANTHROPIC_API_KEY
   ```
3. Start it. The first start downloads the speech model (about 460 MB for `small`).
   ```bash
   docker compose up -d --build
   docker compose logs -f bot   # wait for "ready as ..."
   ```

## Commands

| Command | |
|---|---|
| `!scribe start [title]` | Join your voice channel and start transcribing |
| `!scribe stop` | Stop and post the notes |
| `!scribe status` | Show what is being recorded |
| `!scribe channel #channel` | Post notes in that channel (`off` to undo). Needs Manage Community |

It also leaves and writes the notes about 10 seconds after everyone has left the voice channel. Captions always go to the channel where `start` was typed, and so do the notes unless you choose a notes channel. All settings are described in `.env.example`.

## Privacy

The bot announces when it starts recording. Many places require everyone's consent, so make sure people know. Transcripts and notes are kept in the `bot-data` volume until you delete them.

## Development

```bash
docker run --rm -v "$PWD:/app" -w /app node:22-bookworm-slim npm test
```
