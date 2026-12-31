import { expect, test } from "vitest";
import { RepeatPolicy } from "../../../teleproto/client/rpc/RepeatPolicy";
import { Repeats } from "../../../teleproto/client/rpc/Repeats";
import { connected } from "./connected";

const passing = { errorMessage: "INTERNAL", isTemporary: true };

function countOf(repeats: Repeats): number {
    let sends = 1;
    while (repeats.pauseAfter(passing) !== undefined) sends++;
    return sends;
}

test("a request is sent five times or more, as long as its pauses stay within a minute, or eight seconds for a bot", () => {
    const policy = new RepeatPolicy({});
    expect([countOf(policy.ofRequest({})), countOf(policy.ofRequest({}, true))]).toEqual([6, 5]);
    expect([countOf(policy.ofFilePart()), countOf(policy.ofFilePart(true))]).toEqual([6, 4]);
});

test("a number given by the program is kept to exactly", () => {
    const policy = new RepeatPolicy({ requestRetries: 3 });
    expect([countOf(policy.ofRequest({})), countOf(policy.ofRequest({ maxRetryCount: 0 })), countOf(policy.ofRequest({ maxRetryCount: 9 }))]).toEqual([3, 1, 10]);
    expect(countOf(policy.ofFilePart())).toBe(6);
});

test("file parts wait as long as the program allows, if that is longer", () => {
    const wait = (floodSleepThreshold: number | undefined, seconds: number) =>
        new RepeatPolicy({ floodSleepThreshold }).ofFilePart(true).pauseAfter({ errorMessage: `FLOOD_WAIT_${seconds}`, isTemporary: true });
    expect([wait(undefined, 9), wait(0, 8), wait(300, 250)]).toEqual([undefined, 8, 250]);
});

test("the members of the client from before read and set the same numbers", () => {
    const { client } = connected();
    expect([client._requestRetries, client._floodSleepThreshold, client.floodSleepThreshold]).toEqual([5, 60, 60]);
    client._requestRetries = 2;
    client.floodSleepThreshold = 100_000;
    expect([countOf(client._repeatPolicy.ofRequest({})), client._floodSleepThreshold]).toEqual([2, 86_400]);
    const given = connected({ requestRetries: 7, floodSleepThreshold: 0 }).client;
    expect([given._requestRetries, given.floodSleepThreshold]).toEqual([7, 0]);
});
