SUM = 9019743287e443c55e5737a7297f38e5e358561701d6db2d905afb114390c410
hearth-audio: hearth-audio.c vendor/miniaudio.h
	cc -O2 -Wall -o $@ hearth-audio.c -lpthread -lm -ldl
vendor/miniaudio.h:
	mkdir -p vendor && curl -sfL -o $@ https://raw.githubusercontent.com/mackron/miniaudio/0.11.22/miniaudio.h
	echo "$(SUM)  $@" | sha256sum -c || { rm -f $@; exit 1; }
