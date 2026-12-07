#!/bin/bash
# Keep the server's lifetime tied to its ability to answer GameSpy queries.
# Exiting this launcher lets xvfb-run and Tini exit, then Docker's restart
# policy starts the entire container again (including Wine and Xvfb).
set -eu -o pipefail

if [ "$#" -lt 2 ]; then
	echo 'Usage: supervise.sh HEALTHCHECK COMMAND [ARG ...]' >&2
	exit 2
fi
healthcheck=$1
shift

: "${CE_WATCHDOG_START_PERIOD:=90}"
: "${CE_WATCHDOG_INTERVAL:=15}"
: "${CE_WATCHDOG_TIMEOUT:=5}"
: "${CE_WATCHDOG_RETRIES:=3}"
for setting in CE_WATCHDOG_START_PERIOD CE_WATCHDOG_INTERVAL CE_WATCHDOG_TIMEOUT CE_WATCHDOG_RETRIES; do
	value=${!setting}
	if ! [[ "$value" =~ ^(0|[1-9][0-9]*)$ ]] || { [ "$setting" != CE_WATCHDOG_START_PERIOD ] && [ "$value" = 0 ]; }; then
		echo "[ce] $setting must be an integer >= 1 (start period may be 0)" >&2
		exit 2
	fi
done

server_pid=
watchdog_pid=
supervisor_pid=$$
cleanup() {
	trap - TERM INT USR1
	if [ -n "$watchdog_pid" ]; then kill "$watchdog_pid" 2>/dev/null || true; fi
	if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 1' USR1

"$@" &
server_pid=$!
(
	# Do not inherit the launcher's exit trap in the watchdog subprocess.
	trap - EXIT TERM INT USR1
	startup_deadline=$((SECONDS + CE_WATCHDOG_START_PERIOD))
	ready=0
	failures=0
	while sleep "$CE_WATCHDOG_INTERVAL"; do
		probe_started=$SECONDS
		if output=$(timeout -s KILL "$CE_WATCHDOG_TIMEOUT" /bin/bash "$healthcheck" 2>&1); then
			ready=1
			failures=0
		elif [ "$ready" = 1 ] || [ "$probe_started" -ge "$startup_deadline" ]; then
			failures=$((failures + 1))
			printf '[ce] watchdog: health check failed (%s/%s): %s\n' "$failures" "$CE_WATCHDOG_RETRIES" "$output" >&2
			if [ "$failures" -ge "$CE_WATCHDOG_RETRIES" ]; then
				echo '[ce] watchdog: server unresponsive; exiting for Docker to restart' >&2
				kill -USR1 "$supervisor_pid"
				exit 0
			fi
		fi
	done
) &
watchdog_pid=$!

# wait is interrupted by the watchdog's USR1 or a normal container stop.
# Preserve the server's exit status if it exits on its own.
wait "$server_pid"
