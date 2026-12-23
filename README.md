<img src="logo.svg" alt="Cannu's logo, a C made of pixels" width="96">

# Cannu

Run Claude Code agents in parallel on any git repo, each with its own running
copy of your app, from one board in your browser.

![Cannu demo: start a task, preview its copy of the app, merge it, then schedule another before the weekly limit resets](docs/images/demo.webp)

- **Every task runs its own app.** Each task gets its own branch, worktree,
  port, data folder and Claude Code session. Preview the copies side by side.
- **Works around your plan limits.** Rings show your 5-hour and weekly usage.
  At the limit Cannu holds agents and resumes them after the reset. Tasks can
  be scheduled to start just before a reset so leftover quota isn't wasted.
- **Check, then merge locally.** Check and merge runs your repo's check against
  a fresh copy of the branch's app, then merges into main. It never pushes.
- **A written trail in your repo.** Every message you send is saved word for
  word in the task's `prompts.md`, next to the agent's `log.md` and
  `decisions.md`.
- **Nothing to install.** Node built-ins only, no build step. Runs on your
  laptop or in Docker on a server, and works from your phone.

## Quick start

You need Node 24 or later, git, and Claude Code logged in.

```
npm install -g cannu
cannu                 # then open http://localhost:4000
```

Or from a clone, `node server.js`.

Click **Add your first repo**, then **+ New task**. Cannu guesses how to set up
and run your app from its lockfile, `package.json` and `mise.toml`, and you can
change any of it in the UI.

> [!WARNING]
> Cannu has no login and starts agents that run commands. It listens on
> `127.0.0.1` only. To reach it from another device, use a private network
> such as Tailscale, or a reverse proxy with auth. Never listen on `0.0.0.0` on
> a network you don't control.

### In Docker on a server

Log in to Claude Code on the host first; the container uses that login.
If `id -u` doesn't print 1000, set `user` in `docker-compose.yml` to your own user
and group ID before starting it.

```
curl -O https://raw.githubusercontent.com/oli-bailey/cannu/main/docker-compose.yml
docker compose up -d        # then open http://localhost:4000
```

Keep Cannu's repos in their own clones, not in folders a live container
builds from: agents commit to them and Cannu merges into their
main. Behind a reverse proxy, the first Preview asks how previews should reach
you. More in [Running on a server](docs/server.md).

## How a task works

1. **Start.** Cannu creates a branch and worktree, copies in local files
   (`.env`, a database), runs setup, starts the app on its own port, seeds it,
   and starts the agent on your prompt.
2. **Work.** Chat with the agent from its card, or open the real session in a
   terminal. Anything the agent was refused shows on the card with
   **Allow once** and **Always allow**.
3. **Ship.** Check and merge runs the check against a fresh copy of the app and
   merges into main. On a failed check or a conflict, Cannu drafts a message
   asking the agent to fix it, for you to send.

Agents can do anything in their own branch and folder. Cannu's rules stop them
touching what's shared: no pushing, no switching branches, no git outside
their folder. A hook checks every action. These rules catch mistakes, not a
determined agent, so use an OS sandbox if you need a real wall.

## Configure a repo

How Cannu works on a repo is set in the UI. The main branch, setup, copy, app,
seed and check commands, and whether task notes are committed, are first set in
the **Add repo** popup. After that, change them in **Settings → Repo**, the same
form for the repo whose board is shown. Model, system prompt and permissions are
under **Settings → Agent defaults**. Only the notes
folder (`notes`) needs a hand edit of `cannu.json`. Saving writes `cannu.json` to
the repo's root and commits it on main, so the settings travel with the repo.

Copy and setup run when a task's folder is made, so a change applies to new
tasks. Existing tasks keep the files and packages they already have.

When adding a repo with no `cannu.json`, Cannu guesses the settings from what's
in the folder: the package manager's install command, the start or dev script,
the check or test script, and `.env` plus any SQLite files in `data/` to copy.
SQLite files are copied with `VACUUM INTO`, so a database in use copies safely.

Every key is optional, and only what differs from the defaults is saved:

```json
{
  "copy": [".env", "data/app.db"],
  "setup": ["npm ci"],
  "app": "npm run dev",
  "seed": ["npm run seed"],
  "check": "npm test"
}
```

The app must listen on `$PORT`. Commands also get `$DATA_DIR`, `$APP_URL` and
`$FEATURE_SLUG`.
`cannu.example.json` sets every key.

## The name

Cannu is named after Can Nü (蠶女), the silkworm girl of Chinese myth. Each
agent spins its own thread, and Cannu weaves them together.

## Licence

[Apache-2.0](LICENSE)
