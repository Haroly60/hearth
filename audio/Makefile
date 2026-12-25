SUM = 9019743287e443c55e5737a7297f38e5e358561701d6db2d905afb114390c410
CC ?= cc
hearth-audio: hearth-audio.c vendor/miniaudio.h
	$(CC) -O2 -Wall -o $@ hearth-audio.c -lpthread -lm $(LIBS)
vendor/miniaudio.h:
	mkdir -p vendor && curl -sfL --retry 5 --retry-all-errors --retry-delay 3 -o $@ https://raw.githubusercontent.com/mackron/miniaudio/0.11.22/miniaudio.h
	echo "$(SUM)  $@" | (sha256sum -c || shasum -a 256 -c) || { rm -f $@; exit 1; }
