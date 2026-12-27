"""Counts what real rclone asks of S3 storage, because each call is billed. Skipped where rclone is missing."""
import hashlib
import os
import shutil
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit
from xml.sax.saxutils import escape

from remote import B2Remote

WHEN = "Sat, 26 Dec 2026 10:00:00 GMT"


def _etag(key, data):
    """A file uploaded in parts has an ETag that is not its checksum."""
    return f'"{hashlib.md5(data).hexdigest()}{"-2" if "parts" in key else ""}"'


class FakeS3(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    objects, calls, refuse = {}, [], False

    def log_message(self, *args):
        pass

    def _key(self):
        parts = urlsplit(self.path)
        return unquote(parts.path).lstrip("/").partition("/")[2], parse_qs(parts.query)

    def _send(self, status, body=b"", headers=(), head=False):
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _object(self, head):
        key, query = self._key()
        if not key and not head:
            return self._list(query)
        self.calls.append("B " + ("HEAD " if head else "GET ") + key)
        if self.refuse:   # a daily cap: downloads and file lookups are refused, listings still work
            return self._send(403, head=head)
        data = self.objects.get(key)
        if data is None:
            return self._send(404, head=head)
        self._send(200, data, [("ETag", _etag(key, data)), ("Last-Modified", WHEN),
                               ("Content-Type", "application/octet-stream")], head)

    def _list(self, query):
        self.calls.append("C LIST")
        prefix = query.get("prefix", [""])[0]
        delimiter = query.get("delimiter", [""])[0]
        rows, folders = [], set()
        for key, data in sorted(self.objects.items()):
            if not key.startswith(prefix):
                continue
            rest = key[len(prefix):]
            if delimiter and delimiter in rest:
                folders.add(prefix + rest.split(delimiter)[0] + delimiter)
                continue
            rows.append(f"<Contents><Key>{escape(key)}</Key><LastModified>2026-12-26T10:00:00.000Z</LastModified>"
                        f'<ETag>{_etag(key, data)}</ETag><Size>{len(data)}</Size></Contents>')
        rows += [f"<CommonPrefixes><Prefix>{escape(f)}</Prefix></CommonPrefixes>" for f in sorted(folders)]
        body = ('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>bucket</Name>'
                f"<IsTruncated>false</IsTruncated>{''.join(rows)}</ListBucketResult>").encode()
        self._send(200, body, [("Content-Type", "application/xml")])

    def do_GET(self):
        self._object(False)

    def do_HEAD(self):
        self._object(True)

    def do_PUT(self):
        key, _ = self._key()
        data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.calls.append("A PUT " + key)
        self.objects[key] = data
        self._send(200, headers=[("ETag", f'"{hashlib.md5(data).hexdigest()}"')])


@unittest.skipUnless(shutil.which("rclone"), "rclone is not installed")
class RcloneCallsTest(unittest.TestCase):
    def setUp(self):
        FakeS3.objects = {f"img/{n}.jpg": bytes([n]) * 100 for n in range(20)}
        FakeS3.objects.update({"data/people.json": b"[]", "img/odd [1] {x}.jpg": b"odd"})
        FakeS3.objects["img/parts.jpg"] = b"big" * 100
        FakeS3.calls = []
        FakeS3.refuse = False
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeS3)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.env = patch.dict(os.environ, {
            "RCLONE_CONFIG_B2_TYPE": "s3", "RCLONE_CONFIG_B2_PROVIDER": "Other",
            "RCLONE_CONFIG_B2_ENDPOINT": f"http://127.0.0.1:{self.server.server_port}",
            "RCLONE_CONFIG_B2_NO_CHECK_BUCKET": "true", "RCLONE_CONFIG_B2_ACCESS_KEY_ID": "test",
            "RCLONE_CONFIG_B2_SECRET_ACCESS_KEY": "test", "RCLONE_CONFIG": os.devnull})
        self.env.start()
        self.remote = B2Remote("bucket")
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.env.stop()
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def billed(self):
        return [c for c in FakeS3.calls if c.startswith("B ")]

    def test_listing_asks_nothing_about_each_file(self):
        self.assertEqual(len(self.remote.ls("img/")), 22)
        inventory = self.remote.inventory()
        self.assertEqual(inventory["img/parts.jpg"][0], 300)
        self.assertTrue(inventory["img/parts.jpg"][1].startswith("at:2026-12-26T"))
        self.assertEqual(self.billed(), [])

    def test_fetch_downloads_each_file_once(self):
        keys = ["img/1.jpg", "img/odd [1] {x}.jpg", "data/people.json", "img/parts.jpg"]
        self.remote.fetch(keys, self.tmp.name)
        got = sorted(p.relative_to(self.tmp.name).as_posix() for p in Path(self.tmp.name).rglob("*") if p.is_file())
        self.assertEqual(got, sorted(keys))
        self.assertEqual(sorted(self.billed()), sorted(f"B GET {key}" for key in keys))

    def test_a_whole_folder_download_is_one_call_per_file(self):
        self.assertEqual(self.remote.pull_dir("img/", self.tmp.name), 22)
        self.assertEqual(len(self.billed()), 22)

    def test_an_upload_is_not_read_back(self):
        self.remote.put("state/x.json", b"{}")
        self.assertEqual(FakeS3.objects["state/x.json"], b"{}")
        self.assertEqual([c for c in self.billed() if c.startswith("B GET")], [])
        self.assertLessEqual(len(self.billed()), 1)

    def test_a_refused_read_is_an_error_not_a_missing_file(self):
        FakeS3.refuse = True
        with self.assertRaises(RuntimeError):
            self.remote.get("data/people.json")
        with self.assertRaises(RuntimeError):
            self.remote.pull_dir("img/", self.tmp.name)

    def test_one_file_reads_and_a_missing_one_is_none(self):
        self.assertEqual(self.remote.get("data/people.json"), b"[]")
        self.assertLessEqual(len(self.billed()), 2)
        self.assertIsNone(self.remote.get("data/nothing.json"))
        FakeS3.objects["data/empty.json"] = b""
        self.assertEqual(self.remote.get("data/empty.json"), b"")


if __name__ == "__main__":
    unittest.main()
