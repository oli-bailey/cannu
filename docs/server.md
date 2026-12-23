# Running on a server

## Docker

[`docker-compose.yml`](../docker-compose.yml) runs the published image,
`ghcr.io/oli-bailey/cannu` (amd64 and arm64). In a clone,
`docker compose up -d --build` builds it from the Dockerfile instead.

- Your home folder is mounted at the same path, and `HOME` points at it. So
  the container uses the host's Claude Code login, keeps Cannu's config and
  state in `~/.cannu` like an npm install does, and can add any repo under
  your home.
- Set `user` in `docker-compose.yml` to your own user and group ID (`id -u`,
  `id -g`) if they aren't 1000.
- The image has node, git and Claude Code only. A repo whose setup or app
  needs more (python, a compiler) needs an image built `FROM` this one.
- Cannu's code is only inside the container, and each worktree's hook points
  there. Open session gives a `docker exec -it cannu ...` command, so the
  session runs in the container. `claude` run straight in a worktree on the
  host works, but its messages don't reach the task's `prompts.md`.

## Previews

Preview on a card opens that task's own copy of the app. On a laptop, or on a
server you open at `host:4000` (over Tailscale or a LAN), it goes straight to
the task's port. Behind a reverse proxy there's no port to go to, so the first
Preview opens Settings at its Previews page (also under the Settings button). It has three
ways, each with a Test button:

- **One preview address**: one more proxy host, such as
  `cannu-preview.example.com`, pointed at Cannu's preview port (Cannu's port
  plus 50, so 4050). Every task is under `/<repo>/<task>/`. Apps that use
  absolute paths still work: Cannu redirects such a request to the task its
  Referer (or, failing that, the last task you opened) came from, and rewrites
  redirects and cookie paths. A client-side router that reads
  `location.pathname` needs `BASE_PATH` as its base.
- **Subdomains**: a wildcard name and certificate, such as
  `*.cannu.example.com`, pointed at Cannu's own port. Each task is at
  `<task>--<repo>.cannu.example.com`, at the root of its own origin, so apps
  need nothing.
- **Ports**: straight to `host:<port>`, for when the browser can reach them.

Either proxy mode keeps previews on a different origin from Cannu's page, so a
preview's scripts can't use Cannu's API. Keep the Host header and turn on
WebSockets in the proxy host. In those modes a task's app gets `HOST=127.0.0.1`
(it only has to be reachable by Cannu; an app that ignores `HOST` still works),
and in address mode `BASE_PATH=/<repo>/<task>`, which is removed before
requests reach the app. The choice is saved under `preview` in `config.json`.

## Where Cannu keeps its files

Installed from npm (and in Docker), `config.json` and the `local/` folder
(logs, each repo's state) are in `~/.cannu`, so upgrading doesn't touch them.
Run from a clone, they sit next to the code.

## Releasing

Bump `version` in `package.json`, commit, then tag and push the tag:

```
git tag v0.2.0 && git push origin v0.2.0
```

[`release.yml`](../.github/workflows/release.yml) checks the tag matches
`package.json`, publishes that version to npm, and pushes the image to
`ghcr.io/oli-bailey/cannu` tagged `v0.2.0` and `latest`.
