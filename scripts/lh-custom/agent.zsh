# Source this file only for LobeHub operations. Never alter PATH or the connection process.
typeset -g _LH_CUSTOM_DIR="${${(%):-%x}:A:h}"

if [[ -n ${LOBEHUB_AGENT_ID:-} && -n ${LOBEHUB_OPERATION_ID:-} ]]; then
  function lh() {
    if [[ -z ${LOBEHUB_AGENT_ID:-} || -z ${LOBEHUB_OPERATION_ID:-} ]]; then
      command lh "$@"
      return $?
    fi

    local -a args=("$@")
    local offset=0
    if (( ${#args[@]} > 0 )) && [[ ${args[1]} == man ]]; then
      offset=1
    fi

    if (( ${#args[@]} <= offset )) || [[ ${args[$((offset + 1))]} != channel ]]; then
      command lh "$@"
      return $?
    fi

    local manifest="$_LH_CUSTOM_DIR/channel-commands"
    local validator="$_LH_CUSTOM_DIR/validate-command-list.sh"
    if [[ ! -f $validator || ! -r $validator ]]; then
      print -u2 -r -- \
        "lh-custom command list unavailable: $validator is missing. Restore the lh-custom scripts, then retry."
      return 2
    fi

    local validated_commands
    if ! validated_commands=$(/bin/sh "$validator" "$manifest" 2>/dev/null); then
      print -u2 -r -- \
        "lh-custom command list unavailable or invalid: $manifest. Restore it from the same lh-custom release, then retry."
      return 2
    fi
    if [[ -z $validated_commands ]]; then
      print -u2 -r -- \
        "lh-custom command list unavailable: $manifest produced no commands. Restore the lh-custom scripts, then retry."
      return 2
    fi
    local -a channel_commands=("${(@f)validated_commands}")

    local subcommand=''
    if (( ${#args[@]} > offset + 1 )); then
      subcommand=${args[$((offset + 2))]}
    fi

    local use_custom=0
    case $subcommand in
      ''|-h|--help|help) use_custom=1 ;;
    esac
    if (( ! use_custom )); then
      local candidate
      for candidate in "${channel_commands[@]}"; do
        if [[ $subcommand == $candidate ]]; then
          use_custom=1
          break
        fi
      done
    fi

    if (( ! use_custom )); then
      command lh "$@"
      return $?
    fi

    local custom="$HOME/.local/bin/lh-custom"
    if [[ ! -f $custom || ! -x $custom ]]; then
      print -u2 -r -- \
        "lh-custom unavailable: $custom is missing or not executable. Install or restore it, then retry."
      return 127
    fi

    "$custom" "$@"
    return $?
  }
fi
