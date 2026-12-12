# Papertrail on Hugging Face Spaces (Docker SDK, free "CPU basic" hardware).
#
# Copy this file and README.md (from this folder) into a new Docker Space. The
# image clones the public GitHub repo at build time, so the Space needs no copy
# of the code and no GitHub token. To deploy a newer commit: Space → Settings →
# "Factory rebuild" (a plain restart reuses the cached clone).
#
# Secrets (Space → Settings → Variables and secrets): GEMINI_API_KEY. Without it
# the app runs in extractive mode.
#
# Storage: the free tier has no persistent disk, so accounts and documents live
# in the container and are lost whenever the Space restarts, rebuilds or sleeps.
FROM node:22-bookworm-slim

# git to fetch the code; build tools only in case better-sqlite3 has no
# prebuilt binary for this platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# Spaces run the container as uid 1000, which is the image's `node` user.
USER node
WORKDIR /home/node

ARG REPO_URL=https://github.com/priyanshsen19/Papertrail.git
ARG BRANCH=main
RUN git clone --depth 1 --branch "$BRANCH" "$REPO_URL" app

WORKDIR /home/node/app
RUN npm ci --no-audit --no-fund
RUN NEXT_TELEMETRY_DISABLED=1 npm run build --workspace @papertrail/web

# The Space serves port 7860 over HTTPS at https://<user>-<space>.hf.space.
# TRUST_PROXY: requests reach the app through Hugging Face's proxy on a private
# network, so per-visitor rate limits use the client IP that proxy appends.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    WEB_PORT=7860 \
    API_PORT=4000 \
    DATA_DIR=/home/node/app/data \
    COOKIE_SECURE=true \
    TRUST_PROXY="loopback, uniquelocal"
EXPOSE 7860

CMD ["node", "scripts/start.mjs", "--no-build"]
