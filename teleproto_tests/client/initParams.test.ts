import { test } from "node:test";
import assert from "node:assert/strict";
import { Api } from "../../teleproto/tl";
import { TelegramClient } from "../../teleproto/client/TelegramClient";
import { StringSession } from "../../teleproto/sessions";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";

function plain(value: Api.TypeJSONValue): unknown {
    if (value instanceof Api.JsonObject) return value.value.map((entry) => [entry.key, plain(entry.value)]);
    if (value instanceof Api.JsonArray) return value.value.map(plain);
    if (value instanceof Api.JsonNull) return null;
    return [value.className, value.value];
}

function params(initParams?: TelegramClientParams["initParams"]) {
    const client = new TelegramClient(new StringSession(""), 1, "hash", { initParams });
    const params = client._buildInitConnection(new Api.help.GetConfig()).params;
    return params && plain(params);
}

const tzOffset = () => (params() as [string, unknown][])[0][1];

test("only tz_offset is sent by default", () => {
    const sent = params() as [string, [string, number]][];
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], "tz_offset");
    assert.equal(sent[0][1][0], "JsonNumber");
    assert.equal(sent[0][1][1] % 900, 0);
});

test("extra keys follow tz_offset", () => {
    assert.deepEqual(params({ installer: "com.android.vending", perf_cat: 2, beta: false }), [
        ["tz_offset", tzOffset()],
        ["installer", ["JsonString", "com.android.vending"]],
        ["perf_cat", ["JsonNumber", 2]],
        ["beta", ["JsonBool", false]],
    ]);
});

test("tz_offset can be overridden or dropped", () => {
    assert.deepEqual(params({ tz_offset: 10800 }), [["tz_offset", ["JsonNumber", 10800]]]);
    assert.deepEqual(params({ tz_offset: undefined, installer: "x" }), [["installer", ["JsonString", "x"]]]);
    assert.equal(params({ tz_offset: undefined }), undefined);
});

test("nested objects, arrays and null are converted", () => {
    assert.deepEqual(params({ tz_offset: undefined, data: { list: [1, "a", null] } }), [
        ["data", [["list", [["JsonNumber", 1], ["JsonString", "a"], null]]]],
    ]);
});

test("values that are not JSON are rejected", () => {
    assert.throws(() => params({ perf_cat: Number.NaN }), /initParams\.perf_cat must be a finite number/);
    assert.throws(() => params({ data: { when: (() => 1) as never } }), /initParams\.data\.when is not a JSON value/);
});
