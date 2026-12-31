import { expect, test } from "vitest";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { KeyTrust, type Verdict } from "../../../../teleproto/network/session/keys/KeyTrust";

const NOW_S = 1_700_000_000;
const DAY_S = 86_400;
const NOW = 10 * DAY_S * 1000;

function trust(ageS: number, workedS?: number, { isLogin = true, isReliable = true } = {}) {
    const clock = new ServerClock();
    clock.observe(NOW_S, NOW);
    if (!isReliable) clock.correct(NOW_S, NOW);
    const judge = new KeyTrust(Object.assign(new AuthKey(), { createdAt: NOW_S - ageS }), clock, isLogin);
    if (workedS !== undefined) judge.worked(NOW - workedS * 1000);
    return judge;
}

test.each<[string, KeyTrust, Verdict]>([
    ["is younger than a minute", trust(59), "kept"],
    ["is a minute old", trust(60), "gone"],
    ["is a day old and has just worked", trust(DAY_S, 1), "gone"],
    ["is older than a day and worked today", trust(DAY_S + 1, DAY_S - 1), "suspended"],
    ["is older than a day and worked yesterday", trust(DAY_S + 1, DAY_S), "gone"],
    ["is older than a day and has not worked yet", trust(DAY_S + 1), "gone"],
    ["has an unknown age and has just worked", trust(NOW_S, 1), "suspended"],
    ["is no login and has just worked", trust(NOW_S, 1, { isLogin: false }), "gone"],
    ["cannot be judged, because the time of the server is unknown", trust(NOW_S, 1, { isReliable: false }), "kept"],
])("a refused key that %s", (_what, key, verdict) => {
    expect(key.judge(NOW)).toBe(verdict);
});

test("a login that the program gave up is not waited for", () => {
    const key = trust(NOW_S, 1);
    key.giveUp();
    expect(key.judge(NOW)).toBe("gone");
});
