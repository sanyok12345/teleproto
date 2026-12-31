import { expect, test } from "vitest";
import { serverDcId } from "../../../teleproto/network/connection/serverDcId";

test("the server knows its test data centers by higher numbers and those for files by negative ones", () => {
    expect([serverDcId(2, false), serverDcId(2, true), serverDcId(4, false, true), serverDcId(-4, false), serverDcId(4, true, true)]).toEqual([2, 10_002, -4, -4, -10_004]);
});
