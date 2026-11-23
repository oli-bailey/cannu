# Cannu with the tools it and its agents run: node, git, Claude Code. Cannu is
# installed from this folder as its npm package, so it keeps its config and
# state in ~/.cannu (mounted by compose). Add your repos' own tools (python, a
# compiler) to the apt line, or build your own image FROM this one.
FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code \
 && corepack enable
COPY . /tmp/cannu
RUN cd /tmp && npm install -g "./$(npm pack ./cannu | tail -1)" && rm -rf /tmp/cannu*
USER node
CMD ["cannu"]
