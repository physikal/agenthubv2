---
title: Running dev servers & long-lived processes
description: How to run a dev server, keep work alive across browser disconnects, and share a port from inside a session.
---

Sessions are designed for long-running work — your shell survives a closed tab, and you can expose a port to your laptop browser. Here's how to make that work, and what does and doesn't outlive the container.

## Your shell already survives disconnects

When you close the browser tab, **your shell keeps running.** The agent keeps it attached to a `dtach` socket inside the container; reopening the session re-attaches to the same shell with scrollback intact. A `npm run dev` you started an hour ago is still going when you come back.

What this *doesn't* survive is the container being destroyed — **End session** or an image rebuild stops every process. Files persist (they're on the home volume); running processes don't. See [Sessions · persistence rules](/docs/web-ui/sessions/#persistence-rules).

## Multiple panes / parallel jobs with tmux

`dtach` keeps one shell alive but has no panes or windows. For splitting your terminal or juggling several long jobs, use `tmux` (pre-installed):

```bash
tmux new -s dev          # start a named session
# Ctrl-b "  → split horizontally,  Ctrl-b %  → vertically
# Ctrl-b d  → detach (jobs keep running)
tmux attach -t dev       # come back to it
```

tmux sessions live as long as the container does, so they ride through browser disconnects just like the base shell.

## Run a dev server and open it in your browser

Start your server bound to a port inside the workspace, then use [`preview`](/docs/clis/supporting-tools/#preview--share-a-local-port-from-the-session) to get a URL your laptop can open:

```bash
npm run dev              # say it's listening on :3000
preview :3000
# → https://your-host.example.com/api/sessions/<id>/preview/port/3000/
```

AgentHub proxies HTTP and WebSocket traffic back to your container. The URL is authenticated by your AgentHub login cookie, so only you (or another logged-in user with access to the session) can reach it — it's not open to the internet.

`preview` also hands out URLs for files:

```bash
preview ./build/report.html
```

## Keeping a process alive past a rebuild

You can't — a destroyed container takes its processes with it. If you need something to outlive rebuilds, it shouldn't live in a workspace session; deploy it. The agent can do that for you through the [`agentdeploy` MCP](/docs/agentdeploy/overview/), which ships apps to a Docker host, a DigitalOcean droplet, or Dokploy. The split is intentional: sessions are for *building*, deployments are for *running*.

## Related

- [Sessions](/docs/web-ui/sessions/) — terminal behavior and what persists.
- [Supporting tools](/docs/clis/supporting-tools/) — `preview`, `tmux`, `dtach`.
- [agentdeploy MCP](/docs/agentdeploy/overview/) — for things that need to keep running.
