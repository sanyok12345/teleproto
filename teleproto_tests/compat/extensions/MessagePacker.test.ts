import { expect, test } from "vitest";
import { MessagePacker } from "../../../teleproto/compat/extensions/MessagePacker";
import { RequestState, SessionState } from "../../../teleproto/network";
import { logger, message, question } from "../../network/openSession";

test("a program can pack requests by itself, messages follow each other", async () => {
    const packer = new MessagePacker(new SessionState(undefined, logger), logger);
    const [first, other, second] = [new RequestState(message("1")), new RequestState(question()), new RequestState(message("2"))];
    const waiting = packer.wait();
    packer.extend([first, other, second]);
    await waiting;
    expect([first.after, other.after, second.after === first, packer.length]).toEqual([undefined, undefined, true, 6]);
    const packed = (await packer.get())!;
    expect([packed.batch, packed.data.length > 0, !!second.msgId, packer.length]).toEqual([[first, other, second], true, true, 3]);
    for (const state of packed.batch) state.resolve(undefined);
    await new Promise((resolve) => setImmediate(resolve));
    expect([packer.length, await packer.get()]).toEqual([0, undefined]);
});

test("requests that come back go before the others", async () => {
    const packer = new MessagePacker(new SessionState(undefined, logger), logger);
    const [early, late] = [new RequestState(message("1")), new RequestState(message("2"))];
    packer.append(late);
    packer.prepend([early]);
    expect([packer.values(), late.after === early]).toEqual([[early, late], true]);
    packer.clear();
    expect(await packer.get()).toBeUndefined();
});
