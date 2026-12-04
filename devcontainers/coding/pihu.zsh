# pihu: run pi with the humanizer output style appended as a system prompt.
# Single shared source with omphu.zsh's layout: the nix host zsh init sources it, and the
# devcontainer rc can do the same. Plain pi stays the real binary; pihu is a silent noop
# where pi is absent. The frontmatter strip matches c2d's style_file handling.
pihu() {
  command -v pi >/dev/null 2>&1 || return 0
  local _hz="$HOME/.claude/output-styles/humanizer.md"
  if [ -f "$_hz" ]; then
    command pi --append-system-prompt "$(sed '1,/^---$/d' "$_hz")" "$@"
  else
    command pi "$@"
  fi
}
