# Baked image for the coding sandbox: deterministic, network-heavy installs that used
# to run per-create in post-create.sh bake in once and ride the layer cache; runtime
# and volume steps (chowns, plugin installs, direnv trust) stay in post-create.sh.
# Features layer on AFTER this image, so nothing here can depend on one: Bun is baked,
# not a feature, which keeps the omp binary in this layer. Versions float (bun/omp
# fetch latest); pin BUN_VERSION / the omp specifier for reproducible rebuilds.

# Base image hook: override with a CUDA-capable base (e.g. nvidia/cuda:12.6.0-devel-ubuntu24.04)
# via a build arg in devcontainer.json if the project needs the CUDA toolkit. The
# default image runs CUDA against the host driver; --gpus=all brings the driver libs in.
ARG BASE_IMAGE=mcr.microsoft.com/devcontainers/base:ubuntu
FROM ${BASE_IMAGE}

# unzip is required by the Bun install script below; python3 runs the TokenEconomizer
# Claude Code plugin's hooks.
RUN apt-get update \
 && apt-get install -y --no-install-recommends direnv unzip python3 \
 && rm -rf /var/lib/apt/lists/*

# Base image leaves the passwd entry on bash and the CLI derives SHELL from it, so
# VS Code and herdr would read bash. post-create.sh writes the Ctrl+Backspace
# bindings into .zshrc (mirrored by the NixOS-WSL host), which expect zsh.
# See docs/wsl-setup.md, "Ctrl+Backspace word delete".
RUN usermod -s /usr/bin/zsh vscode

# .DS_Store out of git for every user: the system gitconfig covers root (docker exec /
# OrbStack attach) and every repo from the container's first second. No per-user
# core.excludesFile, it would shadow this one. See docs/devcontainer.md.
RUN printf '.DS_Store\n' >/etc/gitignore_global \
 && git config --system core.excludesFile /etc/gitignore_global

# Bun + omp (the fallback coding agent), installed as vscode so the omp binary lands in
# /home/vscode/.bun, not shadowed by the ~/.omp volume mounted at runtime. Symlinked
# into /usr/local/bin so every shell, docker exec/OrbStack attach (root) and plugin
# hooks resolve them by absolute path: context-mode writes "/usr/local/bin/bun" into
# its hooks.json, run with a bare /bin/sh that never sees ~/.bun/bin. omp PLUGINS are
# not baked; they live in the ~/.omp volume, installed by post-create.sh.
# pi, the default coding agent, installs from npm in post-create.sh: npm arrives with the
# node feature, which layers on after this image.
USER vscode
ENV BUN_INSTALL=/home/vscode/.bun
ENV PATH=${BUN_INSTALL}/bin:${PATH}
RUN curl -fsSL https://bun.sh/install | bash \
 && bun install -g @oh-my-pi/pi-coding-agent \
 && sudo ln -sf "${BUN_INSTALL}/bin/bun" /usr/local/bin/bun \
 && sudo ln -sf "$(bun pm bin -g)/omp" /usr/local/bin/omp
USER root

# Herdr, a tmux-style multiplexer: omp and Claude Code each get a pane, tracking
# blocked/working/done. Runs INSIDE the container and does not provision containers,
# so it composes with the devcontainer (cmux, host-side, did not fit). One static
# binary in /usr/local/bin so every shell and docker exec/OrbStack attach resolves it.
#
# Pinned release, sha256-verified (no curl|sh). To upgrade, bump HERDR_VERSION and
# refresh both digests from the GitHub release assets:
#   curl -fsSL https://api.github.com/repos/herdrdev/herdr/releases/latest \
#     | grep -E '"(tag_name|name|digest)"'
ARG HERDR_VERSION=0.8.2
ARG TARGETARCH
RUN case "${TARGETARCH}" in \
      arm64) asset=herdr-linux-aarch64; sha=f55610658e1c2e0d2aaef730b4b2ab885f7f8ba00285ab372bfb14f2e3d5b40d ;; \
      amd64) asset=herdr-linux-x86_64;  sha=976150a14d490c94b243ea2e1a7eb2dfb67f12e36b182db90936f6728e6aecf4 ;; \
      *) echo "herdr: unsupported TARGETARCH '${TARGETARCH}'" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /usr/local/bin/herdr \
      "https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}/${asset}" \
 && echo "${sha}  /usr/local/bin/herdr" | sha256sum -c - \
 && chmod +x /usr/local/bin/herdr \
 && herdr --version
