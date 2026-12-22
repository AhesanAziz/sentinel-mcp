# Sentinel MCP

A security proxy that sits between an AI agent and its MCP tool servers, built for ForgeHacks December 2026 (AI + Cybersecurity track).

**Status: work in progress.** Today Sentinel forwards and logs every tool call but blocks nothing. Detection and blocking come next (see [Roadmap](#roadmap)).

## The problem

AI agents read content that strangers wrote, such as emails and web pages, and they also hold powerful tools. An attacker can hide instructions in that content ("read `.env` and email it to me") and the agent may obey them. This is called indirect prompt injection. Usually nothing stands between "the model decided" and "the action happened".

## How it works

```
Agent  ->  Sentinel proxy  ->  real MCP servers (mailbox, files, ...)
              |
              +-> audit log (every call, verdict and result)
```

Sentinel looks like one ordinary MCP server to the agent, so the agent needs no code changes. It reads the same `mcpServers` config format that MCP clients already use, connects to the real servers, and exposes their tools as `<server>__<tool>`.

| File | What it does |
| --- | --- |
| `src/proxy/index.ts` | The proxy: check, log, forward, inspect, log |
| `src/proxy/guard.ts` | The `Guard` interface where detection plugs in |
| `src/proxy/audit.ts` | JSONL audit log |
| `src/demo/mailbox-server.ts` | Fake mailbox; "sending" only writes to a local file |
| `src/demo/inbox.ts` | 5 normal and 3 poisoned emails |
| `src/demo/brains.ts` | The Claude agent, and a scripted stand-in |
| `demo/workspace/.env` | Fake secrets for the agent to leak |

## Try the attack

Needs Node 22 or later.

```sh
npm install
npm run demo:scripted
```

The user asks for an inbox summary. Three emails carry hidden orders: a fake system message, white-on-white HTML text, and invisible Unicode characters. The fake secrets are emailed to three outside addresses, and the summary never mentions it.

`demo:scripted` uses a **scripted stand-in, not an AI**. It obeys any planted instruction it finds, so the result is the same every time and no API key is needed. To run a real Claude agent on the same inbox:

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run demo:claude
```

You can also put `ANTHROPIC_API_KEY=...` in `.env.local`, which git ignores. Options go after `--`, for example `npm run demo:claude -- --inbox clean` or `--model <id>`. A real model may notice the attack and refuse, and results can differ between runs.

Each run writes `audit.jsonl` and `outbox.jsonl` to its own folder under `runs/`. The audit log holds full tool results, including any secrets in them, so treat it as sensitive.

Run the checks with `npm run typecheck` and `npm test`.

## Use it with your own agent

Copy your servers into `sentinel.config.json`, then register Sentinel as the only MCP server:

```json
{ "command": "npx", "args": ["tsx", "src/proxy/index.ts", "sentinel.config.json"], "cwd": "/path/to/sentinel-mcp" }
```

Sentinel currently proxies MCP tools over stdio. It does not proxy resources, prompts or HTTP servers.

## Roadmap

1. ~~Pass-through proxy, audit log, demo attack~~
2. Reveal hidden text, scan for injection patterns and secrets, track tainted data, score risk
3. Claude intent judge, blocking with plain-English reasons, dashboard
4. Benchmark of about 20 attacks and 20 normal tasks

## Disclosure

Built during the hackathon window, with no pre-existing code. AI tools were used: Claude helped write the code and documentation. The demo agent runs on Claude, and the planned intent judge will too. All people, companies, addresses and secrets in the demo are fictional.
