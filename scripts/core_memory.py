# Core's memory step by step, with the settings of the app (Linux). cd core; HEARTH_DATA=<COPY of the data dir> .venv/bin/python -P ../scripts/core_memory.py [ENV=value …]   (~55 s)
import concurrent.futures as cf
import os
import sys
import json
import time
import subprocess
import urllib.request
if not os.environ.get("HEARTH_DATA"): sys.exit("set HEARTH_DATA to a copy of the data dir")
env={**os.environ,"MALLOC_ARENA_MAX":"2","MALLOC_MMAP_THRESHOLD_":"262144","MALLOC_TRIM_THRESHOLD_":"262144",**dict(x.split("=") for x in sys.argv[1:])}
p=subprocess.Popen([".venv/bin/hearth","serve","--port","47999"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
def pss(): return sum(int(l.split()[1]) for l in open(f"/proc/{p.pid}/smaps_rollup") if l.startswith("Pss:"))/1024
def req(m,u,b=None):
    r=urllib.request.Request("http://127.0.0.1:47999"+u,method=m,data=json.dumps(b).encode() if b is not None else None,headers={"content-type":"application/json"}); return urllib.request.urlopen(r,timeout=60).read()
try:
    for _ in range(100):
        try: req("GET","/health"); break
        except Exception: time.sleep(.2)
    last=pss(); print("start %.0f"%last)
    def step(n,f):
        global last
        try: f()
        except Exception as e: print("  ",n,"ERR",str(e)[:80])
        time.sleep(1.5); x=pss(); print("%-26s %+.0f → %.0f"%(n,x-last,x)); last=x
    step("wait 6 s",lambda:time.sleep(6))
    def many():
        with cf.ThreadPoolExecutor(8) as x: list(x.map(lambda k:req("GET",["/library/tracks","/library/albums","/flow/status","/flow/history","/playlists"][k%5]),range(40)))
    step("40 requests, 8 at once",many)
    t=time.time(); many(); print("   the same again: %.2f s"%(time.time()-t)); time.sleep(1)
    seed={"kind":"artist","name":"dekma"}
    step("waves",lambda:[req("POST","/flow/next",{"novelty":.3,"seed":seed if k%2 else None}) for k in range(6)])
    step("wait 25 s",lambda:time.sleep(25))
    step("40 requests",many); step("wait 10 s",lambda:time.sleep(10))
finally: p.terminate(); p.wait(10)
