import assert from "node:assert/strict";
import test from "node:test";
import { isRejected } from "./useStartScan";

void test("only an answer that proves nothing started counts as a rejection", () => {
  for (const httpStatus of [400, 401, 403, 404]) {
    assert.equal(isRejected({ httpStatus }), true, String(httpStatus));
  }
  for (const data of [undefined, null, {}, { httpStatus: 408 }, { httpStatus: 500 }]) {
    assert.equal(isRejected(data), false, JSON.stringify(data));
  }
});
