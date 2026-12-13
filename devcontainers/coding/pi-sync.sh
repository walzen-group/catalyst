#!/usr/bin/env bash
# Move pi's tracked config between the repo template and the ~/.pi volume, where pi's
# agent dir lives. The template is pi/agent in the catalyst repo, bound whole at
# ~/nix/catalyst/pi/agent (devcontainer.json); the extensions load from there in place
# through the local package entry in settings.json, so only the three JSON files copy.
#
#   seed    copy in whatever the volume is missing, leaving what is already there
#           (post-create.sh runs this, so a fresh container starts on the repo config)
#   push    overwrite the volume's copies from the repo, to apply an edit made on the host
#   pull    copy the volume's copies back into the repo, to commit a change made in pi
#
# settings.json names the package as ~/nix/catalyst/pi/agent; the volume copy carries
# the absolute path and pull writes the ~ form back. Packages the container adds on
# its own (post-create.sh: context-mode) stay out of the repo copy on pull and are
# kept in the volume copy on push. See docs/devcontainer.md.
set -euo pipefail

_mode="${1:-seed}"
_tpl="${PI_TEMPLATE_DIR:-$HOME/nix/catalyst/pi/agent}"
_live="${PI_AGENT_DIR:-$HOME/.pi/agent}"
_entries="settings.json models.json keybindings.json"
_local_packages="npm:context-mode"

_to_live() { sed "s|~/nix/catalyst|$HOME/nix/catalyst|g" "$1" >"$2"; }

# Rewrites packages in $1 (live settings): keep=1 re-adds the container-only packages
# from $2 (the replaced live copy), keep=0 strips them for the repo copy.
_packages() { # file previous keep
  node - "$1" "$2" "$3" "$_local_packages" <<'JS'
const fs = require("fs");
const [file, previous, keep, locals] = process.argv.slice(2);
const own = locals.split(" ").filter(Boolean);
const isLocal = (p) => own.some((name) => (typeof p === "string" ? p : p?.source ?? "").startsWith(name));
const settings = JSON.parse(fs.readFileSync(file, "utf8"));
let packages = (settings.packages ?? []).filter((p) => !isLocal(p));
if (keep === "1" && fs.existsSync(previous)) {
  const old = JSON.parse(fs.readFileSync(previous, "utf8")).packages ?? [];
  packages = packages.concat(old.filter(isLocal));
}
settings.packages = packages;
fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
JS
}

case "$_mode" in
  seed | push | pull) ;;
  *)
    echo "usage: pi-sync.sh [seed|push|pull]" >&2
    exit 2
    ;;
esac

mkdir -p "$_live"
for _e in $_entries; do
  _src="$_tpl/$_e" _dst="$_live/$_e"
  case "$_mode" in
    seed) [ -e "$_dst" ] || [ ! -e "$_src" ] || _to_live "$_src" "$_dst" ;;
    push)
      [ -e "$_src" ] || continue
      _prev=""
      [ ! -e "$_dst" ] || { _prev="$(mktemp)"; cp "$_dst" "$_prev"; }
      _to_live "$_src" "$_dst"
      if [ "$_e" = settings.json ] && [ -n "$_prev" ]; then _packages "$_dst" "$_prev" 1; fi
      [ -z "$_prev" ] || rm -f "$_prev"
      ;;
    pull)
      [ -e "$_dst" ] || continue
      sed "s|$HOME/nix/catalyst|~/nix/catalyst|g" "$_dst" >"$_src"
      if [ "$_e" = settings.json ]; then _packages "$_src" "" 0; fi
      ;;
  esac
done
echo "pi-sync: $_mode done ($_tpl <-> $_live)"
