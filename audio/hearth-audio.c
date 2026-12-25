// The sound of Hearth outside the window (round 141). Plays what it is told, one line per command on stdin, events on stdout.
//   play <id> <url|path> <offset s> <gain dB> <rate> <autoplay 0|1>     next <id> <url|path> <gain dB> <rate> <gapless 0|1>     nonext
//   pause  resume  stop  seek <s>  volume <0..1>  crossfade <s>  eq <10 gains dB>  viz <fps, 0 = off>  status  quit
//   → device <name> <latency s>   loading|playing|advance|error|nexterror <id>   ended   pos <id> <s> <duration s, 0 = not known yet> <0|1 playing>   viz <base64, 2048 bins>
// (fields are divided by tabs). `--render <out.f32>`: the same mixer without a sound card, for the tests (test.py).
// Decoding is ffmpeg's, as in Chromium: one process per track, its pipe is the brake — ten seconds are held ready, not the whole track
// (the page holds it all unpacked: 70 MB for 3:28). The end of a track is seen those ten seconds ahead, so joins are exact to the sample.
#define MA_NO_ENCODING
#define MA_NO_DECODING
#define MA_NO_GENERATION
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_ENGINE
#define MINIAUDIO_IMPLEMENTATION
#include "vendor/miniaudio.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef _WIN32
#include <io.h>
#else
#include <sys/wait.h>
#endif

#define SR 44100
#define RING (SR * 10) // frames held ready; more than the longest crossfade (6 s)
#define FFT 4096

#ifdef _WIN32
typedef HANDLE Proc;
#else
typedef pid_t Proc;
#endif

typedef struct {
  char id[128], src[4096];
  double offset, rate;
  float level;
  float *ring; // RING stereo frames
  atomic_long wr, rd; // frames written / read, only grow
  atomic_int eof, quit, failed;
  int fd;
  Proc pid;
  pthread_t th;
} Voice;

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER; // the voices; held by the mixer for one block. A prototype: the real one passes commands without a lock
static Voice *cur, *nxt, *dead[64];
static int ndead, gapless, playing, xf_len;
static Voice *later; // told during a crossfade: what follows the one that is coming in (it was thrown away: every queue ended after two songs)
static int later_gapless;
static long xf_at = -1; // frames of the crossfade done, −1: none
static double crossfade = 2;
static float vol = 0.64f, vol_now = 0.64f;

static int ev_advance, ev_ended;
static float tap[FFT];
static unsigned tap_at;
static atomic_int viz_fps;
static long underruns;

// ---------------------------------------------------------------- one track

// ---------------------------------------------------------------- a child whose output is read (ffmpeg, ffprobe)
#ifdef _WIN32
static wchar_t *wide(const char *u) {
  int n = MultiByteToWideChar(CP_UTF8, 0, u, -1, NULL, 0);
  wchar_t *w = malloc(n * sizeof *w);
  MultiByteToWideChar(CP_UTF8, 0, u, -1, w, n);
  return w;
}
static Proc run(char *const *a, int *out) {
  static char cmd[32768]; // under `one`
  static pthread_mutex_t one = PTHREAD_MUTEX_INITIALIZER; // two at once would hand each other's pipe to both children
  pthread_mutex_lock(&one);
  size_t n = 0;
  for (; *a; a++) { // quoted as CommandLineToArgvW reads it
    if (n) cmd[n++] = ' ';
    cmd[n++] = '"';
    int bs = 0;
    for (const char *c = *a; *c && n < sizeof cmd - 8; c++) {
      if (*c == '"') { for (int i = 0; i <= bs; i++) cmd[n++] = '\\'; }
      bs = *c == '\\' ? bs + 1 : 0;
      cmd[n++] = *c;
    }
    while (bs--> 0) cmd[n++] = '\\';
    cmd[n++] = '"';
  }
  cmd[n] = 0;
  SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, TRUE};
  HANDLE r, w, nul = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  CreatePipe(&r, &w, &sa, 1 << 16);
  SetHandleInformation(r, HANDLE_FLAG_INHERIT, 0);
  STARTUPINFOW si = {0};
  si.cb = sizeof si;
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = nul;
  si.hStdOutput = w;
  si.hStdError = nul;
  PROCESS_INFORMATION pi = {0};
  wchar_t *line = wide(cmd);
  if (CreateProcessW(NULL, line, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) CloseHandle(pi.hThread);
  free(line);
  CloseHandle(w);
  CloseHandle(nul);
  *out = _open_osfhandle((intptr_t)r, _O_RDONLY | _O_BINARY);
  pthread_mutex_unlock(&one);
  return pi.hProcess;
}
static void end(Proc p, int now) {
  if (!p) return;
  if (now) TerminateProcess(p, 1);
  WaitForSingleObject(p, INFINITE);
  CloseHandle(p);
}
#else
static Proc run(char *const *a, int *out) {
  int p[2];
  if (pipe(p)) exit(1);
  fcntl(p[0], F_SETFD, FD_CLOEXEC); // or the next child holds this pipe open
  fcntl(p[1], F_SETFD, FD_CLOEXEC);
  pid_t pid = fork();
  if (!pid) {
    int nul = open("/dev/null", O_RDWR);
    dup2(nul, 0);
    dup2(p[1], 1);
    dup2(nul, 2);
    execvp(a[0], a);
    _exit(127);
  }
  close(p[1]);
  *out = p[0];
  return pid;
}
static void end(Proc p, int now) {
  if (now) kill(p, SIGKILL);
  waitpid(p, NULL, 0);
}
#endif

/** AAC in mp4: the last packet is padded with silence and ffmpeg gives it out; Chromium cuts by the header, so do we. 0: nothing to cut */
static double header_seconds(const char *src) {
  const char *pb = getenv("HEARTH_FFPROBE") ? getenv("HEARTH_FFPROBE") : "ffprobe";
  char *a[] = {(char *)pb, "-v", "quiet", "-select_streams", "a:0", "-show_entries", "format=format_name:stream=duration_ts,time_base", "-of", "default=nw=1", (char *)src, NULL};
  int fd, k;
  Proc pid = run(a, &fd);
  char b[512];
  size_t n = 0;
  while (n < sizeof b - 1 && (k = read(fd, b + n, sizeof b - 1 - n)) > 0) n += k;
  b[n] = 0;
  close(fd);
  end(pid, 0);
  char *d = strstr(b, "duration_ts="), *t = strstr(b, "time_base=1/");
  return strstr(b, "mp4") && d && t ? atof(d + 12) / atof(t + 12) : 0;
}

static void *reader(void *p) {
  Voice *v = p;
  char buf[65536];
  size_t have = 0;
  while (!atomic_load(&v->quit)) {
    long room = RING - (atomic_load(&v->wr) - atomic_load(&v->rd));
    if (room < 8192) { usleep(20000); continue; }
    ssize_t n = read(v->fd, buf + have, sizeof buf - have);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) break;
    have += n;
    long w = atomic_load(&v->wr), k = have / 8;
    for (long i = 0; i < k; i++) memcpy(v->ring + 2 * ((w + i) % RING), buf + 8 * i, 8);
    memmove(buf, buf + 8 * k, have - 8 * k);
    have -= 8 * k;
    atomic_store(&v->wr, w + k);
  }
  if (!atomic_load(&v->quit) && !atomic_load(&v->wr)) atomic_store(&v->failed, 1);
  double sec = atomic_load(&v->quit) || !atomic_load(&v->wr) ? 0 : header_seconds(v->src);
  if (sec > 0) { // what is cut lies seconds ahead of what sounds
    long end = lround((sec / v->rate - v->offset) * SR);
    if (end > atomic_load(&v->rd) && end < atomic_load(&v->wr)) atomic_store(&v->wr, end);
  }
  atomic_store(&v->eof, 1);
  return NULL;
}

static Voice *voice(const char *id, const char *src, double offset, double db, double rate) {
  Voice *v = calloc(1, sizeof *v);
  snprintf(v->id, sizeof v->id, "%s", id);
  snprintf(v->src, sizeof v->src, "%s", src);
  v->offset = offset;
  v->rate = rate > 0.5 && rate < 2 ? rate : 1;
  v->level = fminf(powf(10, db / 20), 1.5f);
  v->ring = malloc(sizeof(float) * 2 * RING);
  char ss[32], af[128];
  snprintf(ss, sizeof ss, "%.6f", offset * v->rate);
  snprintf(af, sizeof af, "aresample=%d,asetrate=%d,aresample=%d", SR, (int)lround(SR * v->rate), SR);
  const char *ff = getenv("HEARTH_FFMPEG") ? getenv("HEARTH_FFMPEG") : "ffmpeg";
  char *a[32];
  int n = 0;
#define A(x) a[n++] = (char *)(x)
  A(ff); A("-v"); A("quiet"); A("-nostdin"); A("-threads"); A("1");
  if (offset > 0) { A("-ss"); A(ss); }
  A("-i"); A(src); A("-map"); A("0:a:0"); A("-vn");
  if (v->rate != 1) { A("-af"); A(af); }
  A("-ac"); A("2"); A("-ar"); A("44100"); A("-f"); A("f32le"); A("-");
  a[n] = NULL;
  v->pid = run(a, &v->fd);
  pthread_create(&v->th, NULL, reader, v);
  return v;
}

static void bury(Voice *v) { // under `mu`; freed by the main thread
  if (v && ndead < 64) dead[ndead++] = v;
}
/** under `mu`: the one that was coming in is what plays now */
static void step(void) {
  bury(cur);
  cur = nxt;
  nxt = later;
  if (later) gapless = later_gapless;
  later = NULL;
  xf_at = -1;
}

static void sweep(void) {
  pthread_mutex_lock(&mu);
  Voice *d[64];
  int n = ndead;
  memcpy(d, dead, sizeof d);
  ndead = 0;
  pthread_mutex_unlock(&mu);
  for (int i = 0; i < n; i++) {
    atomic_store(&d[i]->quit, 1);
    end(d[i]->pid, 1); // its pipe ends, the reader comes back
    pthread_join(d[i]->th, NULL);
    close(d[i]->fd);
    free(d[i]->ring);
    free(d[i]);
  }
}
static long ready(Voice *v) { return atomic_load(&v->wr) - atomic_load(&v->rd); }

// ---------------------------------------------------------------- EQ: peaking filters, Q 1, as BiquadFilterNode

static const double F[10] = {31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000};
static double B[10][5], Z[10][2][2];
static float pre = 1;
static int eq_on;
static void eq(const double *g) {
  double boost = 0;
  eq_on = 0;
  for (int i = 0; i < 10; i++) {
    double db = fmax(-6, fmin(6, g[i])), A = pow(10, db / 40), w = 2 * M_PI * F[i] / SR, al = sin(w) / 2, a0 = 1 + al / A;
    if (fabs(db) > 0.05) eq_on = 1;
    boost = fmax(boost, db);
    B[i][0] = (1 + al * A) / a0; B[i][1] = -2 * cos(w) / a0; B[i][2] = (1 - al * A) / a0; B[i][3] = -2 * cos(w) / a0; B[i][4] = (1 - al / A) / a0;
  }
  pre = powf(10, -boost / 20);
}
static float filter(float x, int c) {
  double y = x * pre;
  for (int i = 0; i < 10; i++) {
    double in = y;
    y = B[i][0] * in + Z[i][c][0];
    Z[i][c][0] = B[i][1] * in - B[i][3] * y + Z[i][c][1];
    Z[i][c][1] = B[i][2] * in - B[i][4] * y;
  }
  return y;
}

// ---------------------------------------------------------------- the mixer

static void mix(float *out, int frames) {
  pthread_mutex_lock(&mu);
  for (int f = 0; f < frames; f++) {
    float l = 0, r = 0;
    if (playing && cur) {
      long have = ready(cur);
      int end = atomic_load(&cur->eof) && (have = ready(cur), 1); // everything that is left is here: the end is known to the sample
      if (xf_at < 0 && end && nxt && !atomic_load(&nxt->failed)) {
        long heard = atomic_load(&cur->rd) + have, want = gapless ? 0 : (long)(fmin(crossfade, heard / 3.0 / SR) * SR);
        if (want > 0 && have <= want && have > 0 && ready(nxt) > 0) { xf_len = have; xf_at = 0; }
      }
      if (have > 0) {
        long i = atomic_load(&cur->rd);
        float g = cur->level * (xf_at >= 0 ? cosf(M_PI / 2 * xf_at / xf_len) : 1);
        l = cur->ring[2 * (i % RING)] * g;
        r = cur->ring[2 * (i % RING) + 1] * g;
        atomic_store(&cur->rd, i + 1);
      } else if (end) {
        // over: the next one from its first sample in this very frame (after a crossfade it has been sounding for a while)
        if (nxt && !atomic_load(&nxt->failed)) {
          if (ready(nxt) > 0 || atomic_load(&nxt->eof)) {
            ev_advance += xf_at < 0;
            step();
            f--; // this frame again, from the new one
            continue;
          }
          underruns++;
        } else {
          bury(cur); cur = NULL; ev_ended = 1; playing = 0;
        }
      } else underruns++;
      if (xf_at >= 0 && nxt && ready(nxt) > 0) {
        long i = atomic_load(&nxt->rd);
        float g = nxt->level * sinf(M_PI / 2 * xf_at / xf_len);
        l += nxt->ring[2 * (i % RING)] * g;
        r += nxt->ring[2 * (i % RING) + 1] * g;
        atomic_store(&nxt->rd, i + 1);
        if (xf_at == 0) ev_advance = 1; // as in the page: the new one is «what plays» from the start of the crossfade
        xf_at++;
      }
    }
    tap[tap_at++ % FFT] = (l + r) / 2;
    if (eq_on) { l = filter(l, 0); r = filter(r, 1); }
    vol_now += (vol - vol_now) * 0.0015f;
    out[2 * f] = l * vol_now;
    out[2 * f + 1] = r * vol_now;
  }
  pthread_mutex_unlock(&mu);
}

// ---------------------------------------------------------------- the picture: what AnalyserNode gives (Blackman, smoothing 0.55, −95…−20 dB)

static void spectrum(void) {
  static float re[FFT], im[FFT], sm[FFT / 2];
  for (int i = 0; i < FFT; i++) {
    double x = 2 * M_PI * i / FFT;
    re[i] = tap[(tap_at + i) % FFT] * (0.42 - 0.5 * cos(x) + 0.08 * cos(2 * x));
    im[i] = 0;
  }
  for (int i = 1, j = 0; i < FFT; i++) {
    int b = FFT >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { float t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (int s = 2; s <= FFT; s <<= 1)
    for (int k = 0; k < s / 2; k++) {
      float wr = cosf(-2 * M_PI * k / s), wi = sinf(-2 * M_PI * k / s);
      for (int i = k; i < FFT; i += s) {
        int j = i + s / 2;
        float xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  static const char E64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  unsigned char q[FFT / 2 + 2] = {0};
  for (int i = 0; i < FFT / 2; i++) {
    sm[i] = 0.55f * sm[i] + 0.45f * hypotf(re[i], im[i]) / FFT;
    q[i] = fmaxf(0, fminf(255, 255 / 75.0f * (20 * log10f(sm[i] + 1e-12f) + 95)));
  }
  char o[(FFT / 2 + 2) / 3 * 4 + 1];
  int n = 0;
  for (int i = 0; i < FFT / 2; i += 3) {
    unsigned x = q[i] << 16 | q[i + 1] << 8 | q[i + 2];
    for (int s = 18; s >= 0; s -= 6) o[n++] = E64[x >> s & 63];
  }
  o[n] = 0;
  printf("viz\t%s\n", o);
}

// ---------------------------------------------------------------- commands and events

static pthread_mutex_t say = PTHREAD_MUTEX_INITIALIZER;
static void report(const char *what, const char *id) {
  pthread_mutex_lock(&say);
  printf("%s\t%s\n", what, id);
  fflush(stdout);
  pthread_mutex_unlock(&say);
}
static double at(Voice *v) { return v->offset + atomic_load(&v->rd) / (double)SR; }

/** what happened in the mixer, said from here */
static void look(void) {
  pthread_mutex_lock(&mu);
  int a = ev_advance, e = ev_ended, bad = cur && atomic_load(&cur->failed), badnext = nxt && atomic_load(&nxt->failed);
  char id[128] = "", nid[128] = "";
  Voice *is = xf_at >= 0 && nxt ? nxt : cur;
  if (is) snprintf(id, sizeof id, "%s", is->id);
  if (badnext) { snprintf(nid, sizeof nid, "%s", nxt->id); bury(nxt); nxt = NULL; }
  if (bad) { bury(cur); cur = NULL; playing = 0; ev_ended = e = 0; }
  ev_advance = ev_ended = 0;
  pthread_mutex_unlock(&mu);
  if (a) report("advance", id);
  if (badnext) report("nexterror", nid);
  if (bad) report("error", id);
  else if (e) report("ended", "");
  sweep();
}
// The device rests in silence. On Windows it is watched here: miniaudio follows a new default device in the middle of its own stream, and
// Bluetooth headphones appear and change several times while they connect — the sound came in bursts after that (owner 2026-12-25). So: wait
// until the default one has settled, then open it anew from nothing.
static ma_device dev;
static int has_dev, dev_on, mute;
static pthread_mutex_t devmu = PTHREAD_MUTEX_INITIALIZER; // dev, has_dev, dev_on
static void callback(ma_device *d, void *out, const void *in, ma_uint32 n) { (void)d; (void)in; mix(out, n); }

static void open_device(void) { // under `devmu`
  ma_device_config c = ma_device_config_init(ma_device_type_playback);
  c.playback.format = ma_format_f32;
  c.playback.channels = 2;
  c.sampleRate = SR;
  c.periodSizeInMilliseconds = 40;
  c.dataCallback = callback;
  c.pulse.pStreamNamePlayback = "Hearth";
#ifdef _WIN32
  c.periodSizeInMilliseconds = 50;
  c.periods = 4;
  c.performanceProfile = ma_performance_profile_conservative;
  c.wasapi.noAutoStreamRouting = MA_TRUE;
#endif
  // the checks play to nobody: a device that only keeps the time
  static ma_context silent;
  static int made;
  ma_backend nobody = ma_backend_null;
  if (mute && !made) made = ma_context_init(&nobody, 1, NULL, &silent) == MA_SUCCESS;
  has_dev = ma_device_init(mute && made ? &silent : NULL, &c, &dev) == MA_SUCCESS;
  if (has_dev && dev_on) ma_device_start(&dev);
  char about[128]; // the seconds between what is mixed and what is heard: the words of a song wait for it
  snprintf(about, sizeof about, "%s\t%.4f", has_dev ? ma_get_backend_name(dev.pContext->backend) : "none",
           has_dev ? dev.playback.internalPeriodSizeInFrames * (double)dev.playback.internalPeriods / dev.playback.internalSampleRate : 0);
  report("device", about);
}
static void sound(int on) {
  pthread_mutex_lock(&devmu);
  playing = on;
  if (has_dev && on != dev_on) on ? ma_device_start(&dev) : ma_device_stop(&dev);
  dev_on = on;
  pthread_mutex_unlock(&devmu);
}

#ifdef _WIN32
#define LOOK_MS 400
static void *keeper(void *p) {
  (void)p;
  CoInitializeEx(NULL, COINIT_MULTITHREADED);
  ma_context ctx;
  if (ma_context_init(NULL, 0, NULL, &ctx) != MA_SUCCESS) return NULL;
  ma_device_id open = {0}, seen = {0};
  int same = 0, first = 1;
  for (;; usleep(LOOK_MS * 1000)) {
    ma_device_info info;
    if (ma_context_get_device_info(&ctx, ma_device_type_playback, NULL, &info) != MA_SUCCESS) { same = 0; continue; } // none at all now
    same = memcmp(&info.id, &seen, sizeof seen) ? 0 : same + 1;
    seen = info.id;
    if (first && has_dev) { open = seen; first = 0; continue; }
    pthread_mutex_lock(&devmu);
    int stopped = !has_dev || (dev_on && ma_device_get_state(&dev) != ma_device_state_started);
    pthread_mutex_unlock(&devmu);
    if (same < 2 || (!stopped && !memcmp(&seen, &open, sizeof open))) continue; // the same for most of a second: it has settled
    pthread_mutex_lock(&devmu);
    if (has_dev) ma_device_uninit(&dev);
    open_device();
    pthread_mutex_unlock(&devmu);
    open = seen;
    first = same = 0;
  }
  return NULL;
}
#endif

static void *watcher(void *p) {
  (void)p;
  for (int n = 0;; n++) {
    int fps = atomic_load(&viz_fps);
    usleep(fps ? 1000000 / fps : 40000);
    look();
    if (fps && playing) {
      pthread_mutex_lock(&say);
      spectrum();
      fflush(stdout);
      pthread_mutex_unlock(&say);
    }
  }
  return NULL;
}


static int command(char *s) {
  char *a[12] = {0};
  int n = 0;
  s[strcspn(s, "\r\n")] = 0;
  for (char *t = strtok(s, "\t"); t && n < 12; t = strtok(NULL, "\t")) a[n++] = t;
  if (!n) return 1;
#define IS(x, k) (!strcmp(a[0], x) && n > (k))
  if (IS("play", 6)) {
    report("loading", a[1]);
    Voice *v = nxt && xf_at < 0 && !strcmp(nxt->src, a[2]) && atof(a[3]) == 0 ? nxt : voice(a[1], a[2], atof(a[3]), atof(a[4]), atof(a[5]));
    int go = atoi(a[6]);
    pthread_mutex_lock(&mu);
    if (v == nxt) nxt = NULL;
    bury(cur); bury(nxt); bury(later);
    cur = v; nxt = later = NULL; xf_at = -1; ev_advance = ev_ended = 0;
    pthread_mutex_unlock(&mu);
    while (!ready(v) && !atomic_load(&v->eof)) usleep(500);
    if (atomic_load(&v->failed)) return 1;
    report("playing", a[1]);
    sound(go);
  } else if (IS("next", 5)) {
    Voice *v = voice(a[1], a[2], 0, atof(a[3]), atof(a[4]));
    pthread_mutex_lock(&mu);
    if (xf_at < 0) { bury(nxt); nxt = v; gapless = atoi(a[5]); }
    else { bury(later); later = v; later_gapless = atoi(a[5]); }
    pthread_mutex_unlock(&mu);
  } else if (IS("nonext", 0)) {
    pthread_mutex_lock(&mu);
    if (xf_at < 0) { bury(nxt); nxt = NULL; }
    else { bury(later); later = NULL; }
    pthread_mutex_unlock(&mu);
  } else if (IS("pause", 0)) sound(0);
  else if (IS("resume", 0)) { if (cur) sound(1); }
  else if (IS("stop", 0)) {
    sound(0);
    pthread_mutex_lock(&mu);
    bury(cur); bury(nxt); bury(later); cur = nxt = later = NULL; xf_at = -1;
    pthread_mutex_unlock(&mu);
  } else if (IS("seek", 1)) {
    pthread_mutex_lock(&mu);
    if (xf_at >= 0 && nxt) step(); // in a crossfade the new one is what plays
    Voice c = cur ? *cur : (Voice){0};
    pthread_mutex_unlock(&mu);
    if (!c.src[0]) return 1;
    Voice *v = voice(c.id, c.src, atof(a[1]), 0, c.rate);
    v->level = c.level;
    while (!ready(v) && !atomic_load(&v->eof)) usleep(500);
    pthread_mutex_lock(&mu);
    bury(cur); cur = v;
    pthread_mutex_unlock(&mu);
    report("playing", v->id);
  } else if (IS("volume", 1)) vol = powf(fmax(0, fmin(1, atof(a[1]))), 2);
  else if (IS("crossfade", 1)) crossfade = fmax(0, fmin(8, atof(a[1])));
  else if (IS("eq", 10)) {
    double g[10];
    for (int i = 0; i < 10; i++) g[i] = atof(a[i + 1]);
    pthread_mutex_lock(&mu);
    eq(g);
    pthread_mutex_unlock(&mu);
  } else if (IS("viz", 1)) atomic_store(&viz_fps, atoi(a[1]));
  else if (IS("status", 0)) {
    pthread_mutex_lock(&mu);
    Voice *v = xf_at >= 0 && nxt ? nxt : cur;
    char line[256] = "pos\t\t0\t0\t0";
    if (v) snprintf(line, sizeof line, "pos\t%s\t%.4f\t%.4f\t%d", v->id, at(v), atomic_load(&v->eof) ? v->offset + atomic_load(&v->wr) / (double)SR : 0, playing);
    pthread_mutex_unlock(&mu);
    pthread_mutex_lock(&say);
    printf("%s\t%ld\n", line, underruns);
    fflush(stdout);
    pthread_mutex_unlock(&say);
  } else if (IS("quit", 0)) return 0;
  return 1;
}

int main(int argc, char **argv) {
  static char line[8192];
#ifdef _WIN32
  _setmode(0, _O_BINARY);
  _setmode(1, _O_BINARY);
#else
  signal(SIGPIPE, SIG_IGN);
#endif
  if (argc > 2 && !strcmp(argv[1], "--render")) { // commands up to an empty line, then everything to the file as fast as it goes
    FILE *o = fopen(argv[2], "wb");
    float b[512];
    while (fgets(line, sizeof line, stdin) && line[0] != '\n' && line[0] != '\r') command(line);
    vol_now = vol;
    while (cur) {
      while (cur && ((ready(cur) < 256 && !atomic_load(&cur->eof)) || (nxt && ready(nxt) < 256 && !atomic_load(&nxt->eof)))) usleep(200);
      // the real one has ten seconds in hand before the end comes: here the pipe is let to fill up as well
      while (cur && ready(cur) < RING - 9000 && !atomic_load(&cur->eof)) usleep(200);
      mix(b, 256);
      fwrite(b, 8, 256, o);
      look();
    }
    fclose(o);
    return 0;
  }
  mute = getenv("HEARTH_SILENT") != NULL;
  pthread_mutex_lock(&devmu);
  open_device();
  pthread_mutex_unlock(&devmu);
#ifdef _WIN32
  pthread_t k;
  if (!mute) pthread_create(&k, NULL, keeper, NULL);
#endif
  pthread_t w;
  pthread_create(&w, NULL, watcher, NULL);
  while (fgets(line, sizeof line, stdin) && command(line)) {}
  pthread_mutex_lock(&devmu); // and never again: the keeper must not open another
  if (has_dev) ma_device_uninit(&dev);
  pthread_mutex_lock(&mu);
  bury(cur); bury(nxt); bury(later); cur = nxt = later = NULL;
  pthread_mutex_unlock(&mu);
  sweep();
  return 0;
}
