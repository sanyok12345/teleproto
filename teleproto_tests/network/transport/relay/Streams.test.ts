import { expect, test } from "vitest";
import type { RelaySocket } from "../../../../teleproto/network/transport/relay/RelaySocket";
import { Streams } from "../../../../teleproto/network/transport/relay/Streams";

const stream = () => ({ id: 0 }) as RelaySocket;

test("a number is used again only after all the others, and not while it may still be spoken about", () => {
    const streams = new Streams();
    const [first, second, third] = [stream(), stream(), stream()];
    for (const each of [first, second, third]) streams.add(each);
    streams.remove(second);
    Object.assign(streams, { lastId: 0xfffffe });
    const [last, next] = [stream(), stream()];
    streams.add(last);
    streams.add(next);
    expect([first.id, second.id, third.id, last.id, next.id]).toEqual([1, 2, 3, 0xffffff, 4]);
    expect([streams.size, streams.wasClosed(2), streams.wasClosed(3), streams.remove(second)]).toEqual([4, true, false, false]);
});

test("the last four thousand streams that closed are remembered", () => {
    const streams = new Streams();
    const all = Array.from({ length: 5000 }, stream);
    for (const each of all) {
        streams.add(each);
        streams.remove(each);
    }
    expect([streams.wasClosed(904), streams.wasClosed(905), streams.wasClosed(5000)]).toEqual([false, true, true]);
});
