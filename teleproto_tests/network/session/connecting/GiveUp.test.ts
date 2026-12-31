import { expect, test } from "vitest";
import { ProxyRejectedError } from "../../../../teleproto/errors";
import { GiveUp, type RetryLimits } from "../../../../teleproto/network/session/connecting/GiveUp";
import { SessionStopped } from "../../../../teleproto/network/session/SessionStopped";

const refused = new Error("ECONNREFUSED");
const rejected = new ProxyRejectedError("407");

function giveUp(options: Partial<RetryLimits> = {}) {
    const counter = new GiveUp({ dcId: 2, ...options });
    /** How the session ends, if it does. */
    const endOf = (act: () => void) => {
        try {
            act();
        } catch (error) {
            if (error instanceof SessionStopped) return `${error.message}${error.isBroken ? ", broken" : ""}`;
            throw error;
        }
        return undefined;
    };
    /** How many failures the session takes before it ends. */
    const failuresUntilEnd = (error = refused, most = 50) => {
        for (let count = 1; count <= most; count++) if (endOf(() => counter.attemptFailed(error))) return count;
        return Infinity;
    };
    return { counter, endOf, failuresUntilEnd };
}

test("without limits a session never gives up", () => {
    expect([giveUp().failuresUntilEnd(), giveUp().endOf(() => {})]).toEqual([Infinity, undefined]);
});

test("the first connection and later ones have limits of their own", () => {
    const { counter, failuresUntilEnd } = giveUp({ retries: 2, reconnectRetries: 1 });
    expect([failuresUntilEnd(), counter.hasFailed]).toEqual([3, true]);
    const later = giveUp({ retries: 2, reconnectRetries: 1 });
    later.counter.connected();
    expect(later.failuresUntilEnd()).toBe(2);
});

test("the last attempt is known beforehand", () => {
    const { counter, endOf } = giveUp({ retries: 1 });
    const known = [counter.isLastAttempt];
    counter.attemptFailed(refused);
    known.push(counter.isLastAttempt);
    expect([known, endOf(() => counter.attemptFailed(refused))]).toEqual([[false, true], "ECONNREFUSED"]);
});

test("only an answer of the server sets the count back, not a connection", () => {
    const { counter, endOf } = giveUp({ reconnectRetries: 2 });
    counter.connected();
    counter.connectionLost();
    counter.connected();
    expect(counter.hasFailed).toBe(true);
    counter.answered();
    expect(counter.hasFailed).toBe(false);
    counter.connectionLost();
    counter.connectionLost();
    expect(endOf(() => counter.connectionLost())).toBe("Maximum reconnection retries reached. Aborting!, broken");
});

test("a session that must not reconnect ends with its connection", () => {
    const { counter, endOf } = giveUp({ autoReconnect: false });
    counter.connected();
    expect(endOf(() => counter.connectionLost())).toBe("Connection to dc 2 was lost");
});

test("a proxy that refuses the first connection ends it at once, later only the sixth refusal in a row does", () => {
    expect(giveUp().failuresUntilEnd(rejected)).toBe(1);
    const { counter, endOf, failuresUntilEnd } = giveUp();
    counter.connected();
    for (let round = 0; round < 4; round++) for (const error of [rejected, rejected, rejected, refused]) counter.attemptFailed(error);
    expect([failuresUntilEnd(rejected), endOf(() => counter.attemptFailed(rejected))]).toEqual([6, "407, broken"]);
});
