import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { Dialog } from "../../teleproto/tl/custom/dialog";

const person = new Api.User({ id: bigInt(1), accessHash: bigInt(7), firstName: "Ann" });
const inputPerson = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(7) });

function offline() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const invoke = vi.spyOn(client, "invoke").mockRejectedValue(new Error("offline"));
    return { client, invoke };
}

test("a dialog stands for its chat", async () => {
    const { client, invoke } = offline();
    const peer = new Api.PeerUser({ userId: bigInt(1) });
    const dialog = new Dialog(client, new Api.Dialog({ peer, topMessage: 1 } as never), new Map([["1", person]]));
    expect(await client.getInputEntity(dialog as never)).toEqual(inputPerson);
    expect(invoke).not.toHaveBeenCalled();
});

test("a known person is found by every kind of ID without a request", async () => {
    const { client, invoke } = offline();
    client._entityCache.add([person]);
    for (const id of [1, "1", BigInt(1), bigInt(1), new Api.PeerUser({ userId: bigInt(1) }), person, inputPerson]) {
        expect(await client.getInputEntity(id as never)).toEqual(inputPerson);
    }
    expect(invoke).not.toHaveBeenCalled();
});
