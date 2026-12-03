"""A background server run (Python, on Modal): runs the code and sends its result back.

The sandbox's own command starts this once the run's files are written (src/lib/server/modal.ts,
startOnModal). It reads .job.json next to it: `command` (the code under its time limit, as for a
run that waits in the request), `callback` (the app's /api/runs/<id>/complete) and `token` (that
run's one-time secret). It runs the command with stdout and stderr to files, then POSTs
{token, exitCode, stdout, stderr, ms} to the callback, retrying a few times: the app stores the
result for the user, whether or not their page is open.

While the code runs, a small .status.json next to it says what is happening (the phase, how long
the code has run, its latest line of output); the app reads it to show the user live progress.
It also carries the numbers the code logs as it goes (log(loss=...) through bj_capture, or the
{'loss': ...} lines a Hugging Face Trainer prints), thinned to a few hundred points a series, and
the GPU's use (nvidia-smi) when the run has one: the cell draws them as a live training view.

Standard library only: it runs before, and apart from, the user's code.
"""

import ast
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
# stdout ends with bj_capture's outputs bundle (up to SERVER_OUTPUT_BYTES as base64), so its tail is
# kept; stderr's tail has the error. The request must stay under the host's 4.5 MB body limit.
MAX_STDOUT = 3_900_000
MAX_STDERR = 250_000
ATTEMPTS = 6


def tail(path, limit):
    """The file's last `limit` bytes as text ("" when it doesn't exist)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - limit))
            data = f.read()
    except OSError:
        return ""
    text = data.decode("utf-8", "replace")
    return ("[output truncated]\n" + text) if size > limit else text


def last_line(*paths, limit=160):
    """The latest non-empty line written to any of the files (the newest file wins), as a terminal
    would show it: after a carriage return only the redraw counts. "" when there is none."""
    best = (0.0, "")
    for path in paths:
        try:
            mtime = os.path.getmtime(path)
            with open(path, "rb") as f:
                f.seek(0, os.SEEK_END)
                f.seek(max(0, f.tell() - 4000))
                text = f.read().decode("utf-8", "replace")
        except OSError:
            continue
        if "\x00BJ-OUTPUTS\x00" in text:  # the outputs bundle at the end of stdout isn't a line to show
            text = text.split("\x00BJ-OUTPUTS\x00", 1)[0]
        lines = [seg.split("\r")[-1].strip() for seg in text.replace("\r\n", "\n").split("\n")]
        lines = ["".join(c for c in ln if c.isprintable()) for ln in lines]
        lines = [ln for ln in lines if ln]
        if lines and mtime >= best[0]:
            best = (mtime, lines[-1][:limit])
    return best[1]


MAX_SERIES = 6  # the most series one status carries (the first ones logged)
SERIES_POINTS = 200  # the most points a series keeps (older ones thinned evenly)


# What a Trainer prints that isn't a curve to draw (the epoch is the x, the rest are one-off totals).
NOT_CURVES = {"epoch", "total_flos", "step"}


def number(v):
    """A printed value as a number when it is one (some Trainer versions print "2.31" as text)."""
    if isinstance(v, str):
        try:
            return float(v)
        except ValueError:
            return None
    return v


class LiveSeries:
    """The numbers a run has logged so far, per name, read as they are written: the BJ_LIVE file
    (bj_capture's log()) and stdout lines that are a dict of numbers with a loss in it (what a
    Hugging Face Trainer prints, e.g. {'loss': 2.31, 'learning_rate': 5e-05, 'epoch': 0.1}).
    Each series keeps at most SERIES_POINTS [step, value] points: when full, every other one goes
    and later points are kept at the new spacing, so the whole run stays in view."""

    def __init__(self, live_path, out_path):
        self.files = {live_path: 0, out_path: 0}
        self.live_path = live_path
        self.series = {}  # name -> {"n": points seen, "every": keep each n-th, "points": [[step, v]]}

    def add(self, name, value):
        name = str(name)[:60]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value in (float("inf"), float("-inf")):
            return
        s = self.series.get(name)
        if s is None:
            if len(self.series) >= MAX_SERIES:
                return
            s = self.series[name] = {"n": 0, "every": 1, "points": []}
        step = s["n"]
        s["n"] += 1
        if step % s["every"]:
            return
        s["points"].append([step, round(float(value), 6)])
        if len(s["points"]) > SERIES_POINTS:
            s["points"] = s["points"][::2]
            s["every"] *= 2

    def _new_lines(self, path):
        """Whole lines written to `path` since the last read (a half-written last line waits)."""
        try:
            with open(path, "rb") as f:
                f.seek(self.files[path])
                data = f.read(4_000_000)
        except OSError:
            return []
        end = data.rfind(b"\n")
        if end < 0:
            return []
        self.files[path] += end + 1
        return data[:end].decode("utf-8", "replace").split("\n")

    def read(self):
        for path in self.files:
            for line in self._new_lines(path):
                line = line.split("\r")[-1].strip()
                if path == self.live_path:
                    try:
                        o = json.loads(line)
                        self.add(o["k"], o["v"])
                    except (ValueError, KeyError, TypeError):
                        pass
                elif line.startswith("{") and line.endswith("}") and len(line) < 2000 and "loss" in line:
                    try:
                        o = ast.literal_eval(line)
                    except (ValueError, SyntaxError, MemoryError, RecursionError):
                        continue
                    if isinstance(o, dict) and any(isinstance(k, str) and k.endswith("loss") for k in o):
                        for k, v in o.items():
                            if isinstance(k, str) and k not in NOT_CURVES and not k.endswith(("_runtime", "_per_second")):
                                self.add(k, number(v))
        return {k: s["points"] for k, s in self.series.items() if s["points"]}


def gpu_use():
    """The GPU's use now, {"util": %, "memUsedMiB", "memTotalMiB"} (the first GPU), or None without one."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5,
        ).stdout
        util, used, total = (float(x) for x in out.strip().splitlines()[0].split(","))
        return {"util": util, "memUsedMiB": used, "memTotalMiB": total}
    except Exception:  # noqa: BLE001 (no GPU, no nvidia-smi, or an answer we can't read)
        return None


def write_status(workdir, phase, elapsed=0.0, line="", series=None, gpu=None):
    """Writes .status.json whole (written aside, then renamed, so a reader never sees half of it)."""
    path = os.path.join(workdir, ".status.json")
    status = {"phase": phase, "elapsedSec": round(elapsed, 1), "line": line}
    if series:
        status["series"] = series
    if gpu:
        status["gpu"] = gpu
    try:
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(status, f)
        os.replace(path + ".tmp", path)
    except OSError:
        pass  # progress is a courtesy: never fail the run over it


def run(job, workdir=HERE, status_every=2.0):
    """Runs the job's command in `workdir`; returns the result to send back."""
    out_path, err_path = os.path.join(workdir, ".stdout"), os.path.join(workdir, ".stderr")
    live_path = os.path.join(workdir, ".live.jsonl")
    started = time.monotonic()
    done = threading.Event()
    live = LiveSeries(live_path, out_path)
    has_gpu = gpu_use() is not None

    def report():
        while not done.is_set():
            series = live.read()
            write_status(workdir, "running", time.monotonic() - started, last_line(out_path, err_path), series, gpu_use() if has_gpu else None)
            done.wait(status_every)

    write_status(workdir, "running")
    reporter = threading.Thread(target=report, daemon=True)
    reporter.start()
    try:
        with open(out_path, "wb") as out, open(err_path, "wb") as err:
            code = subprocess.call(job["command"], cwd=workdir, stdout=out, stderr=err, env={**os.environ, "BJ_LIVE": live_path})
    finally:
        done.set()
        reporter.join(timeout=5)
    ms = int((time.monotonic() - started) * 1000)
    write_status(workdir, "saving", ms / 1000)
    return {
        "token": job["token"],
        "exitCode": code,
        "stdout": tail(out_path, MAX_STDOUT),
        "stderr": tail(err_path, MAX_STDERR),
        "ms": ms,
    }


def send(callback, result, attempts=ATTEMPTS, sleep=time.sleep):
    """POSTs the result; True once the app took it (2xx). Retries network failures and 5xx."""
    body = json.dumps(result).encode("utf-8")
    for i in range(attempts):
        try:
            req = urllib.request.Request(callback, data=body, method="POST", headers={"content-type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                if 200 <= r.status < 300:
                    return True
        except urllib.error.HTTPError as e:
            if e.code < 500:
                print(f"bj_job: the app refused the result ({e.code})", file=sys.stderr)
                return False
        except Exception as e:  # noqa: BLE001 (network errors of any kind: retry)
            print(f"bj_job: sending the result failed ({e}), retrying", file=sys.stderr)
        sleep(min(30, 2**i))
    return False


def main():
    with open(os.path.join(HERE, ".job.json"), encoding="utf-8") as f:
        job = json.load(f)
    result = run(job)
    sys.exit(0 if send(job["callback"], result) else 1)


if __name__ == "__main__":
    main()
