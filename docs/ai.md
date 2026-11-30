# Ask your notes

Ask a question in plain words and Racky answers from your own notes, with small numbered links to the notes each part
of the answer came from. Open **Ask** in the sidebar, or type a question into Ctrl+K and pick "Ask: …".

Follow-up questions keep the conversation going ("and when was that?"). Pick a notebook under the question box to ask
only that notebook. The conversation stays in the browser tab until you start a new one.

## How it works

1. Racky searches your notes for the words in the question, the same full-text index the search box uses, including
   text inside attached PDFs, Office files, pictures and voice notes.
2. It takes the best matches (up to 10, about 60,000 characters in all; long notes are cut down to the parts around the
   words) from notes **you** can read. Encrypted notebooks are never included: the server can't read them.
3. Those notes and the question go to the model an admin picked. The answer streams back with citations.

Nothing is sent anywhere until an admin sets up a model, and only the matching notes are sent, not everything.

## Setting it up (admins)

Settings > **AI answers**. Pick one:

### Claude (Anthropic API)

Paste an API key from [platform.claude.com](https://platform.claude.com/settings/keys). The default model is
`claude-opus-5-5`; `claude-sonnet-5-5` and `claude-haiku-5-5` are cheaper and faster. **Effort** trades speed for
thoroughness (Default is fine for most questions; Low is quickest).

Notes go to Claude as documents with citations turned on, so each citation points at the exact sentence Claude used
(hover a number to see it). If Claude declines a question, the API retries on its default fallback model on its own
(server-side fallback is turned on).

### A local or OpenAI-compatible model

Anything with an OpenAI-style `/chat/completions` endpoint:

| Server | Address | Model, for example |
|---|---|---|
| Ollama | `http://192.168.1.10:11434/v1` | `llama3.1:8b`, `qwen2.5:14b` |
| LM Studio | `http://192.168.1.10:1234/v1` | the model you loaded |
| llama.cpp server, vLLM | `http://host:port/v1` | |
| OpenRouter | `https://openrouter.ai/api/v1` (needs a key) | |

A model on your own machine keeps your notes at home. These models are asked to cite notes as `[1]`, `[2]`; smaller ones
do it less reliably, so check the sources list under each answer.

### From the environment

When Settings is empty, Racky reads `RACKY_AI_PROVIDER` (`anthropic` or `openai`), `RACKY_AI_KEY`, `RACKY_AI_URL`,
`RACKY_AI_MODEL` and `RACKY_AI_EFFORT`. Setting only `ANTHROPIC_API_KEY` turns on Claude with the defaults.

## API

`POST /api/ask` streams server-sent events; see [API.md](API.md#ask-your-notes-see-docsaimd).
