#!/bin/bash
set -eu -o pipefail

# Use the same GameSpy query as the server browser. Read one UDP datagram.
exec 3<>/dev/udp/127.0.0.1/4711
printf '%s' '\status\' >&3
if ! timeout 3 dd bs=65536 count=1 status=none <&3 | LC_ALL=C grep -aFq '\gamename\cneagle\'; then
	echo 'No Codename Eagle status reply on 127.0.0.1:4711/udp' >&2
	exit 1
fi
