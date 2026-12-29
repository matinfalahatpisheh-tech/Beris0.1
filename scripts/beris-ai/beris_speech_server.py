"""Hears and speaks Persian for Beris, on this computer only.

Speaks the same HTTP API as other local model servers (/v1/models, /v1/audio/transcriptions,
/v1/audio/speech) and downloads its own models when asked (/api/pull, one JSON line per step).
Needs faster-whisper and piper-tts; setup-beris-ai.ps1 installs them. Only the models in
model-tiers.json can be downloaded, at a fixed revision and with their checksums checked.
"""

import argparse
import hashlib
import io
import json
import os
import threading
import urllib.parse
import urllib.request
import wave
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
MAX_BODY = 40 * 1024 * 1024
CHUNK = 1024 * 1024
CAPABILITY = {"faster-whisper": "transcription", "piper": "speech"}

options = argparse.Namespace()
tiers = {}
loaded = {}
model_lock = threading.Lock()
pull_lock = threading.Lock()


def folder_of(tier):
    return options.models / tier["id"]


def is_installed(tier):
    folder = folder_of(tier)
    return all((folder / f["path"]).is_file() and (folder / f["path"]).stat().st_size == f["size"] for f in tier["files"])


def get_model(tier):
    """Loads a model once and keeps it. Call with model_lock held."""
    if tier["id"] not in loaded:
        folder = folder_of(tier)
        if tier["engine"] == "faster-whisper":
            from faster_whisper import WhisperModel

            loaded[tier["id"]] = WhisperModel(str(folder), device="cpu", compute_type="int8")
        else:
            from piper_tts import PiperVoice

            voice = next(f["path"] for f in tier["files"] if f["path"].endswith(".onnx"))
            loaded[tier["id"]] = PiperVoice.load(str(folder / voice))
    return loaded[tier["id"]]


def transcribe(tier, audio, language):
    with model_lock:
        segments, _ = get_model(tier).transcribe(io.BytesIO(audio), language=language, beam_size=5, vad_filter=True)
        return " ".join(segment.text.strip() for segment in segments).strip()


def speak(tier, text):
    out = io.BytesIO()
    with model_lock, wave.open(out, "wb") as wav:
        get_model(tier).synthesize_wav(text, wav)
    return out.getvalue()


def pull(tier, say):
    """Fetches the missing files, continuing a half-finished one, and reports the bytes so far."""
    for item in tier["files"]:
        target = folder_of(tier) / item["path"]
        total = item["size"]
        if target.is_file() and target.stat().st_size == total:
            say({"status": "ready", "digest": item["path"], "total": total, "completed": total})
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(target.name + ".part")
        done = part.stat().st_size if part.is_file() else 0
        if done > total:
            part.unlink()
            done = 0
        if done < total:
            url = f"{options.source}/{tier['repo']}/resolve/{tier['revision']}/{urllib.parse.quote(item['path'])}"
            request = urllib.request.Request(url, headers={"User-Agent": "beris-speech", **({"Range": f"bytes={done}-"} if done else {})})
            with urllib.request.urlopen(request, timeout=60) as response:
                if done and response.status != 206:
                    done = 0
                with open(part, "ab" if done else "wb") as out:
                    while chunk := response.read(CHUNK):
                        out.write(chunk)
                        done += len(chunk)
                        if done > total:
                            break
                        say({"status": "pulling", "digest": item["path"], "total": total, "completed": done})
        if done < total:
            raise RuntimeError("download ended early")
        if done > total or ("sha256" in item and sha256(part) != item["sha256"]):
            part.unlink()
            raise RuntimeError("the downloaded file is not the expected one")
        os.replace(part, target)
    say({"status": "success"})


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while chunk := source.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def read_form(content_type, body):
    message = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + content_type.encode("latin-1") + b"\r\n\r\n" + body)
    form = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        form[name] = part.get_payload(decode=True) or b""
    return form


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Runs without a console.

    def send(self, status, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def refused(self):
        """A web page open in the browser must not be able to use this server."""
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        if self.headers.get("Origin") or host not in ("127.0.0.1", "localhost"):
            self.close_connection = True
            self.send(403, {"error": "local programs only"})
            return True
        return False

    def do_GET(self):
        if self.refused():
            return
        if self.path == "/api/version":
            self.send(200, {"beris_speech": "1"})
        elif self.path == "/v1/models":
            ready = [t for t in tiers.values() if is_installed(t)]
            self.send(200, {"data": [{"id": t["id"], "object": "model", "capabilities": [CAPABILITY[t["engine"]]]} for t in ready]})
        else:
            self.send(404, {"error": "not found"})

    def do_POST(self):
        if self.refused():
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            self.close_connection = True
            self.send(413, {"error": "too large"})
            return
        body = self.rfile.read(length)
        try:
            if self.path == "/v1/audio/transcriptions":
                form = read_form(self.headers.get("Content-Type") or "", body)
                tier = self.installed(form.get("model", b"").decode("utf-8"), "faster-whisper")
                if tier:
                    language = form.get("language", b"fa").decode("ascii", "ignore")
                    self.send(200, {"text": transcribe(tier, form.get("file", b""), language)})
            elif self.path == "/v1/audio/speech":
                asked = json.loads(body)
                tier = self.installed(asked.get("model"), "piper")
                if tier:
                    self.send(200, speak(tier, str(asked.get("input") or "")[:4000]), "audio/wav")
            elif self.path == "/api/pull":
                self.pull(tiers.get(json.loads(body).get("model")))
            else:
                self.send(404, {"error": "not found"})
        except OSError:
            self.close_connection = True  # The other side went away.
        except Exception as error:  # noqa: BLE001 - the caller needs an answer, whatever failed
            self.send(500, {"error": f"{type(error).__name__}: {error}"[:300]})

    def installed(self, model_id, engine):
        tier = tiers.get(model_id)
        if tier and tier["engine"] == engine and is_installed(tier):
            return tier
        self.send(404, {"error": "model not found"})
        return None

    def pull(self, tier):
        if not tier:
            self.send(404, {"error": "model not found"})
            return
        # A cancelled download notices at its next step that nobody is listening.
        if not pull_lock.acquire(timeout=30):
            self.send(409, {"error": "another download is running"})
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

            def say(event):
                self.wfile.write(json.dumps(event).encode("utf-8") + b"\n")
                self.wfile.flush()

            try:
                pull(tier, say)
            except ConnectionError:
                raise
            except Exception as error:  # noqa: BLE001 - reported to the caller as the last line
                say({"error": f"{type(error).__name__}: {error}"[:300]})
        finally:
            pull_lock.release()


def main():
    data = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "BerisAI"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=int(os.environ.get("BERIS_SPEECH_PORT") or 8771))
    parser.add_argument("--tiers", type=Path, default=HERE / "model-tiers.json")
    parser.add_argument("--models", type=Path, default=data / "models")
    parser.add_argument("--source", default="https://huggingface.co")
    parser.parse_args(namespace=options)
    table = json.loads(options.tiers.read_text(encoding="utf-8"))
    tiers.update({tier["id"]: tier for part in ("hear", "speak") for tier in table[part]})
    ThreadingHTTPServer(("127.0.0.1", options.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
