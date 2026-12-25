"""The sound while the default device changes, on Windows with a virtual sound card (ci.yml, windows-sound). Until 2026-12-25 the program went
silent and hung after the first change: Bluetooth headphones connected while Hearth was running gave bursts or nothing.
python audio/devicetest.py <hearth-audio.exe>     (ffmpeg in PATH, VB-Cable, the AudioDeviceCmdlets module)"""

import os
import subprocess
import sys
import threading
import time

import numpy as np

bad = 0


def ps(c):
    return subprocess.run(["powershell", "-NoProfile", "-Command", c], capture_output=True, text=True, errors="replace").stdout.strip()


def heard(name, s=3):
    """What comes out of the cable: a tone without holes."""
    global bad
    r = subprocess.run(["ffmpeg", "-v", "error", "-f", "dshow", "-i", "audio=CABLE Output (VB-Audio Virtual Cable)", "-t", str(s), "-ac", "2", "-ar", "44100",
                        "-f", "f32le", "-"], capture_output=True)
    x = np.frombuffer(r.stdout, np.float32).reshape(-1, 2)[11025:]
    n = len(x) // 882
    holes = (np.sqrt((x[: n * 882].reshape(n, 882, 2) ** 2).mean(1)) < 0.01).mean(0) if n > 50 else np.ones(2)
    good = holes.max() == 0
    bad += not good
    print("ok  " if good else "FAIL", name, f"silent parts L/R {holes[0]:.0%} / {holes[1]:.0%}", flush=True)


sh = subprocess.Popen(["powershell", "-NoProfile", "-Command", "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
sh.stdin.write("Import-Module AudioDeviceCmdlets\n")


def to(name):
    sh.stdin.write(f"Get-AudioDevice -List | Where-Object {{ $_.Type -eq 'Playback' -and $_.Name -like '*{name}*' }} | Set-AudioDevice | Out-Null; 'done'\n")
    sh.stdin.flush()
    while not sh.stdout.readline().startswith("done"):
        pass


subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=300", "-ac", "2", "tone.flac"], check=True)
p = subprocess.Popen([os.path.abspath(sys.argv[1])], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
said = []
threading.Thread(target=lambda: [said.append(x.strip()) for x in p.stdout], daemon=True).start()


def do(*a):
    p.stdin.write("\t".join(map(str, a)) + "\n")
    p.stdin.flush()


time.sleep(1)
do("volume", 1)
do("play", "a", os.path.abspath("tone.flac"), 0, 0, 1, 1)
time.sleep(2)
heard("it plays")
to("16 Ch")
time.sleep(3)
heard("another default device")
for _ in range(4):
    to("Speakers")
    to("16 Ch")
to("Speakers")
time.sleep(3)
heard("nine changes in a row, as headphones do")
do("pause")
time.sleep(1)
to("16 Ch")
time.sleep(3)
do("resume")
time.sleep(1.5)
heard("changed while paused")
ps("Restart-Service Audiosrv -Force")
time.sleep(5)
heard("the audio service restarted")
said.clear()
do("status")
time.sleep(0.5)
print("ok  " if said else "FAIL", "it answers", said[:1])
p.kill()
sys.exit(bad or not said)
