import assert from "node:assert/strict";
import test from "node:test";
import { encodeUtf8Base64 } from "./useStartScan";

void test("encodeUtf8Base64 safely encodes ASCII and non-Latin-1 UTF-8 payloads", () => {
  const payload = JSON.stringify({
    id: "scan-1",
    targets: ["192.168.1.10", "café.internal", "日本語-host", "🚀"],
  });

  const encoded = encodeUtf8Base64(payload);
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  assert.equal(decoded, payload);
});
