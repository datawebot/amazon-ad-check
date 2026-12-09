#!/usr/bin/env python3
"""Local server for the live Pre-Ad Check prototype.
Serves the hackathon-ideas folder and runs checks against Datawebot with the key from
DATAWEBOT_API_KEY or ~/.datawebot/preadcheck.key. The key never leaves this machine
except in the Authorization header to api.datawebot.com, and is never printed or sent to the page."""
import json, sys, threading, time, uuid
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import engine as E
import mvp_engine as M

JOBS = {}
RUNS = ROOT / "data" / "runs"

def work(job_id, url, keywords):
    job = JOBS[job_id]
    def step(msg):
        job["steps"].append({"msg": msg, "t": round(time.time() - job["t0"])})
    try:
        result, prev = E.run(url, keywords, on_step=step, runs_dir=RUNS)
        job["html"] = E.render(result, prev)
        job["credits"], job["seconds"] = result["credits"], result["seconds"]
        step("Done")
        job["status"] = "done"
    except Exception as ex:  # report any failure to the page, never the key
        job["status"], job["error"] = "error", str(ex)

MVP_JOBS = {}
MVP_LOCK = threading.Lock()

def work_mvp(job_id, target, keywords):
    """One live Day 1 check. Only one runs at a time, so credits are spent once."""
    job = MVP_JOBS[job_id]
    def step(msg=None, phase=None, done=None, total=None):
        if msg:
            job["steps"].append({"msg": msg, "t": round(time.time() - job["t0"])})
        if phase:
            job["phase"] = phase
        if total is not None:
            job["done"], job["total"] = done, total
    try:
        res = M.run_check(target, keywords, M.LiveFetcher(), on_step=step)
        job["html"] = M.render(res)
        job["credits"], job["seconds"] = res["credits"], res["seconds"]
        step(f"Done in {res['seconds']} s · {res['credits']} credits", phase=3)
        job["status"] = "done"
    except Exception as ex:  # report any failure to the page, never the key
        job["status"], job["error"] = "error", str(ex)
    finally:
        MVP_LOCK.release()

def when_wib(iso):
    d = M.to_wib(iso or "")
    return d.strftime("%-d %b, %H:%M WIB") if d else ""

class H(SimpleHTTPRequestHandler):
    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/api/status":
            try:
                E.api_key(); ok = True
            except E.DWError:
                ok = False
            return self._json({"key": ok, "key_file": str(E.KEY_FILE)})
        if u.path == "/api/mvp/job":
            j = MVP_JOBS.get(parse_qs(u.query).get("id", [""])[0])
            if not j:
                return self._json({"error": "unknown job"}, 404)
            return self._json({k: v for k, v in j.items() if k != "t0"})
        if u.path == "/api/mvp/suggest":
            target = parse_qs(u.query).get("url", [""])[0]
            try:
                M.parse_target(target)
            except ValueError as ex:
                return self._json({"error": str(ex), "field": "url"}, 400)
            try:
                E.api_key()
            except E.DWError:
                return self._json({"error": "No Datawebot key on this computer, so keyword ideas are off."}, 400)
            try:
                return self._json(M.suggest_keywords(target))
            except Exception as ex:  # never the key
                return self._json({"error": f"Couldn’t get keyword ideas just now ({ex}). Nothing is charged for a failed read."}, 502)
        if u.path == "/api/mvp/saved":
            name = parse_qs(u.query).get("name", [""])[0]
            try:
                f, asin, kws = M.saved_set(name)
                res = M.run_check(asin, kws, f, save=False)
            except KeyError:
                return self._json({"error": "unknown saved check"}, 404)
            except (FileNotFoundError, E.DWError):
                return self._json({"error": "Saved checks need sample data in data/, which this repo doesn't include. Run a live check instead."}, 404)
            return self._json({"html": M.render(res), "label": res["label"]})
        if u.path == "/api/mvp/last":
            res = M.last_live()
            if not res:
                return self._json({"error": "no live check yet"}, 404)
            return self._json({"html": M.render(res), "when": when_wib(res["ran_at"]), "url": res["url"], "keywords": [k["kw"] for k in res["keywords"]]})
        if u.path == "/api/job":
            j = JOBS.get(parse_qs(u.query).get("id", [""])[0])
            if not j:
                return self._json({"error": "unknown job"}, 404)
            return self._json({k: v for k, v in j.items() if k != "t0"})
        return super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path == "/api/mvp/check":
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            except json.JSONDecodeError:
                return self._json({"error": "bad JSON"}, 400)
            target = (body.get("url") or "").strip()
            kws = [k.strip() for k in (body.get("keywords") or []) if isinstance(k, str) and k.strip()][:3]
            try:
                M.parse_target(target)
            except ValueError as ex:
                return self._json({"error": str(ex), "field": "url"}, 400)
            if not kws:
                return self._json({"error": "Add at least one keyword.", "field": "keywords"}, 400)
            try:
                E.api_key()
            except E.DWError:
                return self._json({"error": "No Datawebot key on this computer, so live checks are off."}, 400)
            if not MVP_LOCK.acquire(blocking=False):
                return self._json({"error": "A check is already running. Wait for it to finish."}, 409)
            job_id = uuid.uuid4().hex[:12]
            MVP_JOBS[job_id] = {"status": "running", "steps": [], "phase": 1, "t0": time.time()}
            threading.Thread(target=work_mvp, args=(job_id, target, kws), daemon=True).start()
            return self._json({"job": job_id})
        if urlparse(self.path).path != "/api/check":
            return self._json({"error": "not found"}, 404)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        except json.JSONDecodeError:
            return self._json({"error": "bad JSON"}, 400)
        url = (body.get("url") or "").strip()
        kws = [k.strip() for k in (body.get("keywords") or []) if k.strip()][:3]
        job_id = uuid.uuid4().hex[:12]
        JOBS[job_id] = {"status": "running", "steps": [], "t0": time.time(), "estimate": 1 + 10 * len(kws)}
        threading.Thread(target=work, args=(job_id, url, kws), daemon=True).start()
        return self._json({"job": job_id, "estimate": 1 + 10 * len(kws)})

    def log_message(self, fmt, *args):
        if "/api/" in str(args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    srv = ThreadingHTTPServer(("127.0.0.1", port), partial(H, directory=str(ROOT)))
    print(f"Pre-Ad Check MVP: http://localhost:{port}/prototype/app-live.html", flush=True)
    srv.serve_forever()
