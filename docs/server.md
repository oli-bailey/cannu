# Running on a server

## Docker

[`compose.yml`](../compose.yml) runs the published image,
`ghcr.io/oli-bailey/cannu` (amd64 and arm64). In a clone,
`docker compose up -d --build` builds it from the Dockerfile instead.

- Your home folder is mounted at the same path, and `HOME` points at it. So
  the container uses the host's Claude Code login, keeps Cannu's config and
  state in `~/.cannu` like an npm install does, and can add any repo under
  your home.
- Set `user` in `compose.yml` to your own user and group ID (`id -u`,
  `id -g`) if they aren't 1000.
- The image has node, git and Claude Code only. A repo whose setup or app
  needs more (python, a compiler) needs an image built `FROM` this one.
- Cannu's code is only inside the container, and each worktree's hook points
  there. Open session gives a `docker exec -it cannu ...` command, so the
  session runs in the container. `claude` run straight in a worktree on the
  host works, but its messages don't reach the task's `prompts.md`.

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
