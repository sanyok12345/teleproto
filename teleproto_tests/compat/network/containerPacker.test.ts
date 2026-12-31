import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { Logger } from "../../../teleproto/extensions";
import { packMessages } from "../../../teleproto/compat/network/containerPacker";
import { RequestState } from "../../../teleproto/compat/network/RequestState";
import { SessionState } from "../../../teleproto/compat/network/SessionState";

const state = () => new SessionState(undefined, new Logger("none" as never));
const text = (length: number) => new RequestState(new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "x".repeat(length) }));
const part = () => new RequestState(new Api.upload.SaveFilePart({ fileId: bigInt(1), filePart: 0, bytes: Buffer.alloc(16) }));

test("a packet takes requests in order up to its limits", async () => {
    const queue = [...Array.from({ length: 1200 }, () => text(1)), text(20_000), text(20_000), part(), part(), text(1)];
    const all = [...queue];
    const sizes: number[] = [];
    while (queue.length) sizes.push((await packMessages(state(), [queue]))!.batch.length);
    expect(sizes).toEqual([910, 291, 1, 1, 1, 1]);
    expect(all.every(({ msgId }) => msgId)).toBe(true);
});

test("cancelled and oversized requests are left out", async () => {
    const [first, cancelled, last] = [text(1), text(1), text(1)];
    const oversized = text(2_000_000);
    const refused = expect(oversized.promise).rejects.toThrow("is too big");
    cancelled.cancelled = true;
    const queue = [first, cancelled, last];
    expect((await packMessages(state(), [[], queue]))!.batch).toEqual([first, last]);
    expect(await packMessages(state(), [[oversized]])).toBeUndefined();
    await refused;
    expect(queue).toHaveLength(0);
});
