#!/bin/sh
# Arguments are created by the trusted main process, never interpolated into shell source.
parent=$1 source=$2 target=$3 backup=$4 result=$5 go=$6 ready=$7 profile=$8
launch() {
  if [ -n "$profile" ]; then /usr/bin/open -n "$target" --args "--user-data-dir=$profile"
  else /usr/bin/open -n "$target"
  fi
}
umask 077
: > "$ready"
count=0
while [ ! -f "$go" ] || kill -0 "$parent" 2>/dev/null; do
  count=$((count + 1))
  if [ "$count" -ge 90 ]; then
    printf '%s' cancelled > "$result"
    /bin/rm -rf "$(/usr/bin/dirname "$source")"
    exit 1
  fi
  /bin/sleep 1
done
if ! /bin/mv "$target" "$backup"; then
  printf '%s' failed > "$result"
  launch
  exit 1
fi
if /bin/mv "$source" "$target" && launch; then
  printf '%s' success > "$result"
  # Keep the previous bundle for manual recovery; no project/configuration paths are touched.
else
  /bin/rm -rf "$target"
  /bin/mv "$backup" "$target"
  printf '%s' failed > "$result"
  launch
  exit 1
fi
