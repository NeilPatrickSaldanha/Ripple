# Ripple — AI Change Impact Engine
*One decision changes. Everything else adapts.*

## Run
```
npm install
npm run dev        # http://localhost:5173
```

## Demo (2 min)
1. Overview → **Demo 1** → **Process Meeting** (builds decision memory + impact graph)
2. **Demo 2** → **Process Meeting** (detects Dec 4 → Dec 18, highlights affected nodes)
3. **Approvals** → review before/after, evidence, certainty → **Approve confirmed & rule-derived** → **Execute**
4. **Impact report** downloads a real Markdown report (also saved to `output/`)
5. **Audit History** shows every recorded, approved, invalidated and executed change

## Analysis engine
- **Primary: OpenAI** (`gpt-5.4-mini` by default, override with `RIPPLE_OPENAI_MODEL`). Put `OPENAI_API_KEY=...` in `.env` (see `.env.example`). The key is loaded **server-side only** by the Vite plugin and never reaches the browser bundle; `.env` is gitignored.
- One structured-output call (`response_format: json_schema`, strict) per meeting returns:
  - **extraction**: decisions, tasks, requirements, with verbatim evidence quotes
  - **decision comparison**: changes to items already in memory (the current memory is sent with the transcript so keys are reused)
  - **dependency analysis**: task → decision links and requirement → task causes, marked stated or inferred
- The sidebar shows a **live connection check** (a real API request at startup) and the model in use.
- **Fallback: local rule engine.** It's deterministic and needs no API. It's used automatically if OpenAI is missing or a request fails, and the meeting is labelled with the reason.
- Guards: the transcript is treated as untrusted data. Cancellations must name the item they cancel, so unmatched ones are flagged and not applied. The LLM never approves or executes anything.

## Certainty levels
- **Confirmed**: stated explicitly in the transcript (e.g. "postponing by two weeks").
- **Rule-derived**: a scheduling rule stated in an earlier meeting (e.g. "one day before launch") re-applied.
- **Proposed**: inferred or no date given. Never applied without approval.

## Execution (what really happens)
| Action | Result |
|---|---|
| Update task/decision dates | Local project state (`data/state.json`) |
| Calendar update | `.ics` file in `output/`; **no external calendar is modified** |
| Revised plan | `output/project-plan-vN.md` |
| Stakeholder comms | Drafts in `outbox/`; **nothing is sent** |
| Report | `output/ripple-impact-report-*.md` + browser download |

Editing an approved proposal invalidates its approval. A newer meeting supersedes unexecuted approvals.

## Wispr Flow
Wispr Flow's MCP server (`https://api.wisprflow.ai/connect/mcp`) uses OAuth, and that OAuth session lives in **Claude Code**, not in this web app. Ripple bridges the two through the `imports/` folder:

```
claude mcp add --transport http wispr-flow https://api.wisprflow.ai/connect/mcp   # once, then /mcp to sign in
npm run wispr:import -- 5     # headless Claude Code: search_meetings + get_meeting → imports/wispr-<id>.json
```
Imported meetings appear on **Meetings → Imports folder**, tagged *Wispr Flow*. Click one to load it, then **Process Meeting**. Paste and file upload also work.
