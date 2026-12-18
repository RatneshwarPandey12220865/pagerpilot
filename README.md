# PagerPilot

**An autonomous AI on-call engineer.** PagerPilot takes alerts from Prometheus Alertmanager, Sentry or any webhook and groups them into incidents. A Claude agent then investigates each incident through MCP tools: it queries metrics, reads logs, looks at recent deploys and searches past incidents and runbooks. It proposes a fix, waits for a human to approve it (in the dashboard or in Slack), runs it, checks that the service recovered, and writes the postmortem.

Every step is visible while it happens, every action is in the audit log, and a kill switch stops all of it.

```
alert ──► ingest & dedupe ──► incident ──► Temporal workflow
                                              │
                         ┌────────────────────┼─────────────────────┐
                         ▼                    ▼                     ▼
                  investigate (Claude)   approval gate        execute + verify
                  read-only MCP tools    dashboard / Slack    runtime MCP, then
                  hypotheses, findings   policy, timeouts     watch the alerts
                         │                                          │
                         └──────────────► postmortem + memory ◄─────┘
```

## What it does

- **Alert ingestion that doesn't page twice.** Alertmanager, Sentry and generic webhooks are normalized into one shape. A repeat of a firing alert (same fingerprint) bumps its count. A new alert for a service with an incident opened in the last 30 minutes joins that incident. Ingest takes a per-service Postgres advisory lock, so an alert storm can't open duplicate incidents.
- **An investigation you can watch.** The agent works in hypotheses. Each tool call is recorded under the hypothesis it tests, and each hypothesis is confirmed or ruled out with evidence. The incident page streams this live (Server-Sent Events) as a timeline and as a graph (React Flow), one column per hypothesis.
- **Tools over MCP.** A gateway serves five MCP servers over Streamable HTTP: Prometheus, Loki, GitHub, Sentry and runtime. The investigating agent only gets tools whose `readOnlyHint` annotation is true, so it cannot restart anything while it is looking. Loki results are clustered into log templates and metric series are summarized before the model sees them, which keeps context small.
- **Remediation behind a policy.** The agent can propose up to three actions: restart, rollback, scale or toggle a feature flag. Each is labelled with a risk, which can never fall below a fixed floor (rollbacks and flag changes are at least medium). What happens next depends on the autonomy setting:
  - `observe`: proposals are shown and nothing runs
  - `suggest` (default): every action needs a human approval
  - `auto_low_risk`: low-risk actions run on their own, the rest wait for approval
- **Durable orchestration.** Each incident is a Temporal workflow. It survives restarts of the worker, keeps approval timeouts (30 minutes by default), receives approve, reject, resolve and halt as signals, and gives remediation a single attempt (it is never retried blindly).
- **Verification, not hope.** After an action runs, the workflow watches the incident's alerts for up to 10 minutes. If they clear, the incident resolves. If not, it tries the next approved proposal or hands the incident to humans.
- **Postmortems and memory.** On resolution Claude writes a blameless postmortem from the full event log as structured output. It covers summary, impact, root cause, detection, resolution, timeline, what went well and what went wrong, and action items owned by teams rather than people. The incident is also embedded (Voyage) so later investigations can find it, along with your runbooks.
- **Safety controls.**
  - A global kill switch: any responder can turn it on, only an admin can turn it off. It is checked before every agent turn and again right before an action runs.
  - A per-incident halt button.
  - Role-based access: viewer, responder, admin.
  - Signed Slack interactions.
  - An audit log of every decision and execution.
  - The system prompt treats log lines, alert text and commit messages as untrusted data, never as instructions.
- **Analytics.** MTTA, MTTM and MTTR, incidents per day and per service, and action approval and success rates. With ClickHouse enabled, it also shows tool-call latency and error rates and the noisiest alert sources.

## Stack

| Layer | Tech |
|---|---|
| Agent | Claude (`claude-opus-5-5`, adaptive thinking, streaming tool use, prompt caching), Anthropic TypeScript SDK |
| Tools | Model Context Protocol (`@modelcontextprotocol/sdk`), Streamable HTTP and stdio |
| Orchestration | Temporal (workflows, signals, queries, heartbeats) |
| API | Fastify 5, JWT auth, Redis rate limiting, SSE |
| Data | PostgreSQL + pgvector (HNSW), Drizzle ORM, Redis pub/sub, ClickHouse (optional) |
| Web | Next.js 15, React 19, Tailwind, React Flow, Recharts |
| Demo env | Prometheus, Alertmanager, Loki, Grafana, three instrumented Node services |

## Quick start

You need Node 20+ and Docker.

```bash
git clone <this repo> && cd pagerpilot
npm install
cp .env.example .env            # then add a Claude credential, see below

docker compose up -d            # Postgres, Redis, Temporal, Prometheus, Alertmanager, Loki, Grafana, demo services
npm run db:migrate

# four terminals
npm run dev:mcp                 # MCP gateway   :4400
npm run dev:worker              # Temporal worker (the agent)
npm run dev:api                 # API           :4300
npm run dev:web                 # dashboard     :3300
```

For Claude credentials, either run `ant auth login` once (the SDK picks it up), or set `ANTHROPIC_API_KEY` in `.env`.

Open http://localhost:3300 and register. The first account becomes the admin.

To run the whole thing in containers instead:

```bash
ALERTMANAGER_TARGET=docker docker compose --profile app up -d --build
```

| URL | What |
|---|---|
| http://localhost:3300 | PagerPilot dashboard |
| http://localhost:8233 | Temporal UI: every incident workflow, its history and signals |
| http://localhost:3301 | Grafana with Prometheus and Loki already wired up |
| http://localhost:9090 / :9093 | Prometheus / Alertmanager |

## Break something

The demo runs `checkout → payments → inventory` with steady traffic, real metrics and logs shipped to Loki. Each scenario has exactly one correct fix, and the agent has to find it from the evidence: the services' `/admin/info` endpoint never reveals the injected fault.

```bash
npm run demo:chaos bad-deploy    # payments ships a release with a null-pointer bug. Fix: roll back (a restart won't help)
npm run demo:chaos saturation    # inventory's DB pool saturates, latency breaks the SLO. Fix: scale out
npm run demo:chaos memory-leak   # checkout leaks memory until allocations fail. Fix: restart
npm run demo:chaos bad-flag      # new-pricing-engine can't price INR. Fix: turn the flag off
npm run demo:chaos reset
```

Alerts fire within 1 to 2 minutes. Then, on the incident page, you can watch the agent:
1. form hypotheses (bad deploy? downstream failure? capacity?);
2. query error ratios per service;
3. find the `TypeError` cluster in payments' logs;
4. line its start up with the 2.3.1 deploy;
5. propose a rollback.

Approve it, and the workflow runs it, watches the error-rate alert clear, resolves the incident and writes the postmortem.

## How the pieces fit

```
apps/
  api/       Fastify: webhooks, incidents, SSE stream, approvals, Slack, runbooks, settings, analytics
  worker/    Temporal worker: the incident workflow, activities and the Claude investigation loop
  mcp/       MCP gateway: prometheus, loki, github, sentry and runtime servers (HTTP, or stdio for Claude Desktop)
  web/       Next.js dashboard
packages/
  core/      Drizzle schema and migrations, config, alert normalization and grouping, events, memory, Slack, Temporal client
demo/
  service/   the instrumented demo service and load generator
  config/    Prometheus rules, Alertmanager, Grafana provisioning
  chaos.mjs  fault injection
```

**The event log is the source of truth.** Everything that happens to an incident is appended to `incident_events` with a monotonic sequence number. That covers alerts, status changes, hypotheses, tool calls, findings, proposals, approvals, executions and notes. It is then published on Redis. The SSE endpoint subscribes first and replays from the client's last sequence second, so a reconnecting browser never misses or duplicates an event. The postmortem is written from this same log.

**The agent loop** ([apps/worker/src/agent/investigate.ts](apps/worker/src/agent/investigate.ts)) is a manual tool-use loop rather than a runner, because every turn has to be audited and stoppable:
- each turn re-checks the kill switch and the halt flag;
- local tool inputs are validated with zod before they run, and MCP servers validate their own;
- tool calls run in order, so each one is filed under the hypothesis recorded just before it;
- token usage is recorded on the incident;
- the model is warned three turns before the 30-turn budget runs out.

It ends when the agent calls `submit_conclusion`.

**Bringing your own infrastructure:**
- **Remediation:** set `RUNTIME_BACKEND=webhook` and actions become HMAC-signed POSTs to `RUNTIME_WEBHOOK_URL` (header `X-PagerPilot-Signature: sha256=<hex>`), which your automation (Argo, Spinnaker, a Lambda) turns into real deploys and restarts. Answer `{"ok": false, "message": "..."}` to refuse; the action is then recorded as failed.
- **Metrics, logs, code and errors:** point `PROMETHEUS_URL`, `LOKI_URL`, `GITHUB_*` and `SENTRY_*` at your own.
- **Claude Desktop:** the MCP servers also run over stdio: `node apps/mcp/dist/stdio.js prometheus`.

## API

All routes except auth, webhooks and Slack need `Authorization: Bearer <jwt>`.

| Method | Route | |
|---|---|---|
| POST | `/auth/register`, `/auth/login` | first user is admin |
| GET/PUT | `/auth/me` | profile and Slack user ID |
| POST | `/webhooks/alertmanager` · `/sentry` · `/generic` | `?token=` or `X-PagerPilot-Token` |
| GET | `/incidents`, `/incidents/:id`, `/incidents/:id/events` | |
| GET | `/incidents/:id/stream?token=&after=` | SSE |
| POST | `/incidents` | declare an incident manually |
| POST | `/incidents/:id/ack` · `/resolve` · `/halt` · `/notes` | responder |
| POST | `/actions/:id/decision` | approve or reject, responder |
| GET | `/incidents/:id/workflow` | live Temporal workflow state |
| CRUD | `/runbooks` | embedded for retrieval |
| GET/PUT | `/settings` · POST `/settings/kill-switch` | admin (anyone can engage the kill switch) |
| GET | `/analytics`, `/audit`, `/integrations/status` | |
| POST | `/slack/interactions` | signed Slack button callbacks |

## Development

```bash
npm run typecheck
npm test                 # vitest: alert normalization and grouping, risk policy, tool schemas, log clustering, auth
npm run build
npm run db:generate      # after editing packages/core/src/db/schema.ts
```

## Not included

These need accounts or infrastructure only you can set up:
- A Slack app: create one with a bot token, `chat:write` scope and interactivity pointed at `/slack/interactions`, then set `SLACK_*`.
- A Voyage key, for semantic search. Without it, search falls back to keyword matching.
- GitHub and Sentry tokens.
- A runtime webhook wired to your real deploy system.
- Production hosting, TLS and secrets management.

## License

MIT
