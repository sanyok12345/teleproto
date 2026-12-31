import { expect, test } from "vitest";
import { askedSeconds, fixedPause, Repeats } from "../../../teleproto/client/rpc/Repeats";

const trouble = { errorMessage: "INTERNAL", isTemporary: true };
const flood = (seconds: number) => ({ errorMessage: `FLOOD_WAIT_${seconds}`, isTemporary: true });

function pauses(repeats: Repeats, refusal: { errorMessage: string; isTemporary?: boolean }, most = 100): number[] {
    const list: number[] = [];
    for (let pause = repeats.pauseAfter(refusal); pause !== undefined && list.length < most; pause = repeats.pauseAfter(refusal)) list.push(pause);
    return list;
}

test("the pauses double up to 64 seconds, and all of them together stay within the limit", () => {
    expect(pauses(new Repeats(1, 60), trouble)).toEqual([1, 2, 4, 8, 16]);
    expect(pauses(new Repeats(1, 8), trouble)).toEqual([1, 2, 4]);
    expect(pauses(new Repeats(1, 400), trouble)).toEqual([1, 2, 4, 8, 16, 32, 64, 64, 64, 64, 64]);
});

test("the least number of sends counts even when the pauses are over the limit", () => {
    expect(pauses(new Repeats(5, 8), trouble)).toEqual([1, 2, 4, 8]);
    expect(pauses(new Repeats(3, 0), trouble)).toEqual([1, 2]);
    expect(pauses(new Repeats(5, 60), flood(50))).toEqual([50, 50, 50, 50]);
    expect(pauses(new Repeats(5, 60), flood(10))).toEqual([10, 10, 10, 10, 10, 10]);
});

test("a repeat without a pause uses up a send as well", () => {
    const repeats = new Repeats(3, 0);
    expect([repeats.another(), repeats.pauseAfter(trouble), repeats.another(), repeats.pauseAfter(trouble)]).toEqual([true, 1, false, undefined]);
    expect(new Repeats(Infinity, 0).another()).toBe(true);
    expect(new Repeats(0, 0).another()).toBe(false);
});

test("a wait with a number is kept, and the growing pauses begin anew after it", () => {
    const repeats = new Repeats(1, 60);
    expect([trouble, trouble, flood(5), trouble].map((refusal) => repeats.pauseAfter(refusal))).toEqual([1, 2, 5, 1]);
});

test("what will not pass is not repeated, unless the caller knows better", () => {
    expect(new Repeats(5, 60).pauseAfter({ errorMessage: "CHAT_INVALID" })).toBeUndefined();
    expect(new Repeats(5, 60).pauseAfter({ errorMessage: "BAD_GATEWAY" }, true)).toBe(1);
});

test("the seconds are read from the names that ask for a wait", () => {
    const names = ["FLOOD_WAIT_7", "FLOOD_PREMIUM_WAIT_7", "FLOOD_TEST_PHONE_WAIT_7", "2FA_CONFIRM_WAIT_7", "TAKEOUT_INIT_DELAY_7"];
    expect(names.map((errorMessage) => askedSeconds({ errorMessage }))).toEqual([7, 7, 7, 7, 7]);
    const others = ["SLOWMODE_WAIT_7", "FLOOD_WAIT_7_HOURS", "FLOOD_WAIT_X", "FLOOD_SKIP_FAILED_WAIT", undefined];
    expect(others.map((errorMessage) => askedSeconds({ errorMessage }))).toEqual(Array(5).fill(undefined));
});

test("a wait lasts between a second and fourteen days", () => {
    const names = ["FLOOD_WAIT_0", "FLOOD_WAIT_99999999", "WORKER_BUSY_TOO_LONG_RETRY", "FLOOD_SKIP_FAILED_WAIT_3", "INTERNAL"];
    expect(names.map((errorMessage) => fixedPause({ errorMessage }))).toEqual([1, 1_209_600, 1, 1, undefined]);
});
