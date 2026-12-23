"""Resolve official release metadata once; execute only a verified native asset.

Python stdlib only. The planners touch metadata, never downloads/executes assets.
'run' uses an immutable plan, downloads without an API token and runs from a
fresh profile. CLI artifacts are temporary, never published by Conclave.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
import zipfile


ROOT = Path(__file__).resolve().parent.parent
REPO = "anomalyco/opencode"
API = f"https://api.github.com/repos/{REPO}/releases/"
DOWNLOAD = f"https://github.com/{REPO}/releases/download/"
LIMIT = 256 << 20
BINARY_LIMIT = 512 << 20
RUNTIMES = {
    "ubuntu-24.04": ("Linux", "x64", "opencode-linux-x64.tar.gz"),
    "macos-15": ("Darwin", "arm64", "opencode-darwin-arm64.zip"),
    "windows-2025": ("Windows", "x64", "opencode-windows-x64.zip"),
}
PINS = json.loads((ROOT / "scripts/opencode-releases.json").read_text(encoding="utf-8"))


class Invalid(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Invalid(reason)


def release_tag(value, candidate=False):
    require(isinstance(value, str) and re.fullmatch(r"v(?:1|2)\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})", value),
            "unsupported OpenCode tag/major (only exact stable v1/v2 supported)")
    require(not candidate or value.startswith("v2."), "candidate must be an exact v2 release")
    return value


def asset_url(tag, name):
    return DOWNLOAD + tag + "/" + name


def validate_plan(p):
    require(isinstance(p, dict) and p.get("os") in RUNTIMES, "unknown matrix platform")
    tag = release_tag(p.get("tag"))
    name = RUNTIMES[p["os"]][2]
    require(p.get("asset") == name, "wrong native CLI asset")
    require(type(p.get("size")) is int and 0 < p["size"] <= LIMIT, "invalid archive size")
    require(isinstance(p.get("digest"), str) and re.fullmatch("sha256:[a-f0-9]{64}", p["digest"]),
            "missing/invalid GitHub SHA-256 digest")
    if tag in PINS:
        require(PINS[tag].get(name) == p["digest"], "published baseline digest differs from reviewed pin")
    return p


def rows(metadata, tag, label):
    require(metadata.get("tag_name") == tag and metadata.get("draft") is False and metadata.get("prerelease") is False,
            "release is not the exact published stable tag")
    require(metadata.get("html_url") == f"https://github.com/{REPO}/releases/tag/{tag}", "unexpected release source")
    assets = metadata.get("assets")
    require(isinstance(assets, list), "missing asset list")
    result = []
    for os_label, (_, _, name) in RUNTIMES.items():
        matches = [a for a in assets if isinstance(a, dict) and a.get("name") == name]
        require(len(matches) == 1, "missing or ambiguous official asset: " + name)
        a = matches[0]
        require(a.get("state") == "uploaded" and a.get("browser_download_url") == asset_url(tag, name),
                "unexpected asset state/origin")
        result.append(validate_plan({"os": os_label, "tag": tag, "label": label, "asset": name,
                                     "digest": a.get("digest"), "size": a.get("size")}))
    return result


class RejectRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise Invalid("unexpected API redirect")


class AssetRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, hdr, newurl):
        u = urllib.parse.urlsplit(newurl)
        require(u.scheme == "https" and u.port in (None, 443) and not u.username and not u.password and
                u.hostname in {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"},
                "unexpected release download origin")
        return super().redirect_request(req, fp, code, msg, hdr, newurl)


def metadata(ref):
    subpath = "latest" if ref == "latest" else "tags/" + release_tag(ref)
    headers = {"User-Agent": "conclave-compat-ci", "Accept": "application/vnd.github+json"}
    token = os.environ.get("CONCLAVE_METADATA_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(API + subpath, headers=headers)
    with urllib.request.build_opener(RejectRedirect()).open(req, timeout=30) as response:
        raw = response.read((2 << 20) + 1)
    require(len(raw) <= 2 << 20, "release metadata exceeds limit")
    value = json.loads(raw)
    require(isinstance(value, dict), "malformed release metadata")
    return value


def pinned_plan(read):
    # No 'latest' or user input here: a broken/new candidate can never stop
    # known baseline jobs from running on their native OS.
    return {"include": [p for tag in PINS for p in rows(read(tag), tag, "pinned")]}


def candidate_plan(read, extra=None):
    latest = read("latest")
    tag = release_tag(latest.get("tag_name"), candidate=True)
    labels = {tag: ["latest"]}
    if extra:
        labels.setdefault(release_tag(extra, candidate=True), []).append("requested")
    result = []
    for item, sources in labels.items():
        checked = rows(latest if item == tag else read(item), item, "+".join(sources))
        if item in PINS:
            # This check still validates the complete official tag/digest/asset
            # metadata against our pins. Those exact bytes run in host_pinned.
            print("+".join(sources) + " " + item + ": covered by pinned native jobs", file=sys.stderr)
        else:
            result.extend(checked)
    return {"include": result}


def copy_verified(stream, target, size, digest):
    h = hashlib.sha256()
    count = 0
    with target.open("xb") as out:
        while True:
            block = stream.read(1024 * 1024)
            if not block:
                break
            count += len(block)
            require(count <= size, "download exceeds published byte size")
            h.update(block)
            out.write(block)
    require(count == size and "sha256:" + h.hexdigest() == digest, "archive SHA-256/size mismatch")


def extract(archive, target, name):
    # Never extract paths from an archive. Only copy a single regular root
    # executable into our explicitly named destination; no symlinks or tools.
    member = "opencode.exe" if name.startswith("opencode-windows-") else "opencode"

    def save(source, length):
        require(0 < length <= BINARY_LIMIT, "invalid executable size")
        with target.open("xb") as out:
            remaining = length
            while remaining:
                chunk = source.read(min(1024 * 1024, remaining))
                require(bool(chunk), "truncated executable")
                out.write(chunk)
                remaining -= len(chunk)
            require(not source.read(1), "oversized executable")

    if name.endswith(".zip"):
        with zipfile.ZipFile(archive) as z:
            entries = [e for e in z.infolist() if e.filename in (member, "./" + member)]
            require(len(entries) == 1, "missing/ambiguous executable in ZIP")
            entry = entries[0]
            kind = stat.S_IFMT(entry.external_attr >> 16)
            require(not entry.is_dir() and kind in (0, stat.S_IFREG) and not entry.flag_bits & 1,
                    "ZIP executable is not a plain file")
            with z.open(entry) as data:
                save(data, entry.file_size)
    else:
        # Bounded, sequential parsing, not tar.extractall. The Linux artifact
        # contains only opencode (plus an optional root directory entry).
        found = False
        with tarfile.open(archive, "r|gz") as t:
            for entry in t:
                if entry.isdir() and entry.name in (".", "./"):
                    continue
                require(not found and entry.name in (member, "./" + member) and entry.isreg() and not entry.sparse,
                        "unexpected tar entry")
                with t.extractfile(entry) as data:
                    save(data, entry.size)
                found = True
        require(found, "missing executable in tar")
    target.chmod(0o700)


def isolated_env(home):
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT") if k in os.environ}
    env.update(HOME=str(home), USERPROFILE=str(home), TMPDIR=str(home), TMP=str(home), TEMP=str(home),
               XDG_CONFIG_HOME=str(home / "cfg"), XDG_CACHE_HOME=str(home / "cache"),
               XDG_STATE_HOME=str(home / "state"), XDG_DATA_HOME=str(home / "data"),
               OPENCODE_DISABLE_AUTOUPDATE="true", OPENCODE_DISABLE_MODELS_FETCH="true")
    if os.name == "nt":
        env.update(APPDATA=str(home / "AppData" / "Roaming"), LOCALAPPDATA=str(home / "AppData" / "Local"),
                   HOMEDRIVE=home.drive, HOMEPATH=str(home)[len(home.drive):])
    return env


def verify_version(stdout, tag):
    require(re.fullmatch(r"(?:opencode\s+)?v?" + re.escape(tag[1:]), stdout.strip()), "CLI version does not match exact release tag")


def run(p, local_archive=None):
    validate_plan(p)
    system, arch, name = RUNTIMES[p["os"]]
    machine = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
    require(platform.system() == system and machine == arch, "wrong native runner architecture for planned binary")
    with tempfile.TemporaryDirectory(prefix="conclave-release-") as tmp:
        d = Path(tmp)
        archive = d / "verified.archive"
        if local_archive:
            stream = Path(local_archive).open("rb")  # same size/digest gate as remote
        else:
            req = urllib.request.Request(asset_url(p["tag"], name), headers={"User-Agent": "conclave-compat-ci"})
            stream = urllib.request.build_opener(AssetRedirect()).open(req, timeout=90)
        with stream:
            copy_verified(stream, archive, p["size"], p["digest"])
        cli = d / ("opencode.exe" if system == "Windows" else "opencode")
        extract(archive, cli, name)
        home = d / "profile"
        home.mkdir()
        env = isolated_env(home)
        result = subprocess.run([str(cli), "--version"], cwd=home, env=env, capture_output=True,
                                text=True, timeout=30, check=True)
        verify_version(result.stdout, p["tag"])
        print("Verified", p["tag"], name, p["digest"], str(p["size"]) + " bytes", flush=True)
        node = shutil.which("node", path=env.get("PATH", ""))
        require(node is not None, "Node runtime missing")
        subprocess.run([node, str(ROOT / "test/opencode-smoke.mjs"), str(cli)],
                       cwd=ROOT, env=env, check=True, timeout=170)
        if p["tag"] == "v2.6.7" and system == "Linux":
            subprocess.run([node, str(ROOT / "test/opencode-handoff-smoke.mjs"), str(cli)],
                           cwd=ROOT, env=env, check=True, timeout=100)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    p = parser.add_subparsers(dest="command", required=True)
    p.add_parser("plan-pinned")
    p.add_parser("plan-candidates")
    r = p.add_parser("run")
    r.add_argument("--archive", help="optional local copy, still digest-checked")
    args = parser.parse_args()
    if args.command != "run":
        plan = pinned_plan(metadata) if args.command == "plan-pinned" else candidate_plan(
            metadata, os.environ.get("CONCLAVE_EXTRA_TAG"))
        print(json.dumps(plan, separators=(",", ":")), flush=True)
    else:
        run(json.loads(os.environ["CONCLAVE_HOST_PLAN"]), args.archive)


if __name__ == "__main__":
    try:
        main()
    except Invalid as e:
        sys.exit("Conclave compatibility gate rejected input: " + str(e))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, tarfile.TarError, zipfile.BadZipFile) as e:
        sys.exit("Conclave compatibility gate failed (" + type(e).__name__ + "); no credential or redirect URL logged.")
