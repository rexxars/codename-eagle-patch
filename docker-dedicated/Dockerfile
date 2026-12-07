# Codename Eagle 1.50 dedicated server on Wine.
# 32-bit Win32 app -> needs wine32:i386, so the image is linux/amd64 only
# (runs on Apple Silicon via Docker Desktop's Rosetta emulation).
#
# Build context is the repo root so the image can bake in ../game/common +
# ../game/demo (game/full is deliberately excluded from the image):
#   docker build --platform linux/amd64 -f docker-dedicated/Dockerfile -t ce-dedicated:1.50 .
FROM debian:bookworm-slim

RUN dpkg --add-architecture i386 \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends \
		wine \
		wine32:i386 \
		xvfb \
		xauth \
		tini \
		procps \
	&& rm -rf /var/lib/apt/lists/*

ENV WINEPREFIX=/wineprefix \
	WINEDEBUG=-all

COPY game/common/ /opt/ce/
COPY game/demo/ /opt/ce/
COPY docker-dedicated/entrypoint.sh /entrypoint.sh
COPY docker-dedicated/healthcheck.sh /healthcheck.sh
COPY docker-dedicated/supervise.sh /supervise.sh
RUN chmod +x /entrypoint.sh

# 24711/udp = game/session traffic (lobby.exe), 4711/udp = GameSpy query port.
EXPOSE 24711/udp 4711/udp

HEALTHCHECK --start-period=90s --interval=15s --timeout=5s --retries=3 \
	CMD ["/bin/bash", "/healthcheck.sh"]

# Forward stop signals to Wine and Xvfb. xvfb-run picks a free display and
# waits for it to be ready before the entrypoint initializes or launches Wine.
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "xvfb-run", "-a", "-e", "/dev/stderr", "-s", "-screen 0 640x480x16", "/entrypoint.sh"]
