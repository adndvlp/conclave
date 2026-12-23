"""Offline gate tests; no GitHub calls, real credentials or downloaded executables."""
from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile


spec = importlib.util.spec_from_file_location("opencode_release", Path(__file__).with_name("opencode_release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
candidate = "v2.999.0"


def metadata(tag):
    return {"tag_name": tag, "draft": False, "prerelease": False,
            "html_url": f"https://github.com/{release.REPO}/releases/tag/{tag}", "assets": [
                {"name": a, "browser_download_url": release.asset_url(tag, a), "size": 42, "state": "uploaded",
                 "digest": release.PINS.get(tag, {}).get(a, "sha256:" + "b" * 64)}
                for _, _, a in release.RUNTIMES.values()]}


def tar(names):
    result = io.BytesIO()
    with tarfile.open(fileobj=result, mode="w:gz") as t:
        for kind, name in names:
            i = tarfile.TarInfo(name)
            i.type = kind
            i.size = 4 if kind == tarfile.REGTYPE else 0
            t.addfile(i, io.BytesIO(b"stub"))
    return result.getvalue()


def zip_bytes(kind, name):
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as z:
        info = zipfile.ZipInfo(name)
        info.create_system = 3
        info.external_attr = (kind | 0o700) << 16
        z.writestr(info, b"stub")
    return result.getvalue()


class ReleaseGates(unittest.TestCase):
    def test_latest_once_deduplicated_exact_platform_rows(self):
        seen = []
        def read(ref):
            seen.append(ref)
            return metadata("v2.6.7" if ref == "latest" else ref)
        rows = release.candidate_plan(read, "v2.6.7")["include"]
        self.assertEqual(seen, ["latest"])
        self.assertEqual(rows, [])
        pins = release.pinned_plan(read)["include"]
        self.assertEqual(len(pins), 9)
        self.assertEqual({r["os"] for r in pins}, set(release.RUNTIMES))
        rows = release.candidate_plan(lambda r: metadata(candidate if r == "latest" else r))["include"]
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(r["label"] == "latest" and r["tag"] == candidate for r in rows))

    def test_unrecognized_or_incomplete_candidate_cannot_suppress_pins(self):
        for failure in ["v3", "digest", "missing"]:
            seen = []
            def read(ref):
                seen.append(ref)
                if ref != "latest":
                    return metadata(ref)
                candidate_meta = metadata("v3.0.0" if failure == "v3" else candidate)
                if failure == "digest":
                    candidate_meta["assets"][0]["digest"] = None
                elif failure == "missing":
                    candidate_meta["assets"].pop()
                return candidate_meta
            with self.subTest(failure=failure):
                pins = release.pinned_plan(read)
                self.assertEqual(len(pins["include"]), 9)
                self.assertNotIn("latest", seen)
                with self.assertRaises(release.Invalid):
                    release.candidate_plan(read)
                self.assertEqual(seen.count("latest"), 1)

    def test_unknown_major_draft_and_unverified_metadata_fail_closed(self):
        for tag in ["v3.1.0", "v1.19.6", "latest", "v2.6.7-rc.1", "v2.6.7\nunsafe"]:
            with self.subTest(tag=tag), self.assertRaises(release.Invalid):
                release.release_tag(tag, candidate=True)
        for key, value in [("draft", True), ("prerelease", True), ("tag_name", "v2.0.0"), ("assets", [])]:
            m = metadata(candidate)
            m[key] = value
            with self.subTest(key=key), self.assertRaises(release.Invalid):
                release.rows(m, candidate, "latest")
        for field, value in [("digest", None), ("digest", ""), ("digest", "sha256:abc"),
                             ("size", release.LIMIT + 1), ("browser_download_url", "https://different.invalid/")]:
            m = metadata(candidate)
            m["assets"][0][field] = value
            with self.subTest(field=field), self.assertRaises(release.Invalid):
                release.rows(m, candidate, "latest")
        m = metadata("v2.6.4")
        m["assets"][0]["digest"] = "sha256:" + "0" * 64
        with self.assertRaisesRegex(release.Invalid, "pin"):
            release.rows(m, "v2.6.4", "pinned")

    def test_exact_version_not_prefix_or_different_major(self):
        for s in ["opencode v2.6.7", "v2.6.7\n", "2.6.7"]:
            release.verify_version(s, "v2.6.7")
        for s in ["opencode v2.6.70", "2.6.7-rc", "prefix 2.6.7", "2.6.7\n2.6.8", "1.19.6"]:
            with self.subTest(version=s), self.assertRaises(release.Invalid):
                release.verify_version(s, "v2.6.7")

    def test_only_expected_regular_binary_is_copied(self):
        for data, name, want_ok in [
            (tar([(tarfile.REGTYPE, "opencode")]), "opencode-linux-x64.tar.gz", True),
            (tar([(tarfile.SYMTYPE, "opencode")]), "opencode-linux-x64.tar.gz", False),
            (tar([(tarfile.REGTYPE, "../other")]), "opencode-linux-x64.tar.gz", False),
            (zip_bytes(stat.S_IFREG, "opencode.exe"), "opencode-windows-x64.zip", True),
            (zip_bytes(stat.S_IFREG, "opencode"), "opencode-darwin-arm64.zip", True),
            (zip_bytes(stat.S_IFLNK, "opencode"), "opencode-darwin-arm64.zip", False),
            (zip_bytes(stat.S_IFREG, "elsewhere/opencode.exe"), "opencode-windows-x64.zip", False),
        ]:
            with self.subTest(asset=name, ok=want_ok), tempfile.TemporaryDirectory() as tmp:
                archive, dst = Path(tmp) / "data", Path(tmp) / "target"
                archive.write_bytes(data)
                if want_ok:
                    release.extract(archive, dst, name)
                    self.assertEqual(dst.read_bytes(), b"stub")
                else:
                    with self.assertRaises(release.Invalid):
                        release.extract(archive, dst, name)
                    self.assertFalse(dst.exists())

    def test_no_execution_on_size_digest_or_arch_failure_and_no_token_in_child(self):
        data = tar([(tarfile.REGTYPE, "opencode")])
        row = release.rows(metadata(candidate), candidate, "latest")[0]
        row.update(size=len(data), digest="sha256:" + hashlib.sha256(data).hexdigest())
        forbidden = ["GH_TOKEN", "GITHUB_TOKEN", "CONCLAVE_METADATA_TOKEN", "OPENAI_API_KEY", "NODE_OPTIONS",
                     "GIT_ASKPASS", "GITHUB_ENV", "ACTIONS_RUNTIME_TOKEN", "SSH_AUTH_SOCK"]
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {k: "not-a-key" for k in forbidden}), \
                patch.object(release.platform, "system", return_value="Linux"), \
                patch.object(release.platform, "machine", return_value="x86_64"), \
                patch.object(release.subprocess, "run") as execute:
            archive = Path(tmp) / "cached"
            archive.write_bytes(data)
            for change in [{"digest": "sha256:" + "0" * 64}, {"size": len(data) - 1}, {"size": len(data) + 1},
                           {"os": "windows-2025", "asset": "opencode-windows-x64.zip"}]:
                with self.subTest(change=change), self.assertRaises(release.Invalid):
                    release.run(dict(row, **change), archive)
            execute.assert_not_called()
            execute.return_value = subprocess.CompletedProcess([], 0, stdout="v2.999.1")
            with self.assertRaisesRegex(release.Invalid, "version"):
                release.run(row, archive)
            self.assertEqual(execute.call_count, 1)
            execute.reset_mock()
            execute.return_value = subprocess.CompletedProcess([], 0, stdout=candidate)
            with redirect_stdout(io.StringIO()):  # simulated executor, not live release evidence
                release.run(row, archive)
            self.assertEqual(execute.call_count, 2)
            for call in execute.call_args_list:
                env = call.kwargs["env"]
                self.assertFalse(set(forbidden) & env.keys())
                self.assertNotEqual(env["HOME"], os.environ.get("HOME"))


if __name__ == "__main__":
    unittest.main()
