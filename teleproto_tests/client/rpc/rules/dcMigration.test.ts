import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, type TelegramClient } from "../../../../teleproto";
import { invoke } from "../../../../teleproto/client/rpc/invoke";
import type { MTProtoSender, RequestState } from "../../../../teleproto/network";
import { answering, refusal } from "../connected";

const question = () => new Api.help.GetNearestDc();

function moving(...answers: unknown[]) {
    const connection = answering(...answers);
    const { client } = connection;
    client.session.setDC(2, "127.0.0.1", 443);
    const elsewhere = vi.fn((state: RequestState) => state.resolve("elsewhere"));
    const moves = vi.spyOn(client, "_switchDC").mockImplementation(async (dcId) => {
        client.session.setDC(dcId, "127.0.0.1", 443);
        client._sender = { addStateToQueue: elsewhere, cancelRequest() {} } as unknown as MTProtoSender;
        return true;
    });
    const asked = vi.spyOn(client, "isUserAuthorized").mockResolvedValue(true);
    return { ...connection, moves, asked, elsewhere };
}

test("the account moves to the data center that Telegram names, and the request with it", async () => {
    const { client, moves, asked } = moving(refusal(303, "USER_MIGRATE_4"));
    expect(await invoke(client, question())).toBe("elsewhere");
    expect([moves.mock.calls, asked.mock.calls.length]).toEqual([[[4]], 0]);
});

test("a client that is signed in does not leave its data center for a phone number", async () => {
    for (const name of ["PHONE_MIGRATE_4", "NETWORK_MIGRATE_4"]) {
        const refused = refusal(303, name);
        const { client, moves } = moving(refused);
        client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
        await expect(invoke(client, question())).rejects.toBe(refused);
        expect(moves).not.toHaveBeenCalled();
    }
});

test("whether somebody is signed in is asked only when nothing tells it", async () => {
    const outcome = async (prepare: (client: TelegramClient) => void) => {
        const { client, asked } = moving(refusal(303, "PHONE_MIGRATE_4"));
        prepare(client);
        return [await invoke(client, question()).catch(({ errorMessage }) => errorMessage), asked.mock.calls.length];
    };
    const storedKey = (client: TelegramClient) => void (client._dcenters.get(2).authorized = true);
    const lostLogin = (client: TelegramClient) => (storedKey(client), void client.updates._suspendAuthorization(refusal(401, "SESSION_REVOKED")));
    expect(await outcome(() => {})).toEqual(["elsewhere", 0]);
    expect(await outcome(storedKey)).toEqual(["PHONE_MIGRATE_4", 1]);
    expect(await outcome(lostLogin)).toEqual(["elsewhere", 0]);
});

test("a request sent elsewhere comes home when the account lives there", async () => {
    const refused = refusal(303, "USER_MIGRATE_2");
    const { client, send, moves } = moving("at home");
    vi.spyOn(client._network, "getSession").mockReturnValue({ addStateToQueue: (state: RequestState) => state.reject(refused), cancelRequest() {} } as never);
    expect(await invoke(client, question(), 4)).toBe("at home");
    const own = { addStateToQueue: (state: RequestState) => state.reject(refused), cancelRequest() {} } as unknown as MTProtoSender;
    send.mockImplementation((state) => state.resolve("at home"));
    expect(await invoke(client, question(), undefined, own)).toBe("at home");
    expect([send.mock.calls.length, moves.mock.calls.length]).toEqual([2, 0]);
});

test("an account that has moved meanwhile does not move again", async () => {
    const { client, moves, elsewhere } = moving(refusal(303, "PHONE_MIGRATE_4"));
    client._dcenters.get(2).authorized = true;
    vi.mocked(client.isUserAuthorized).mockImplementation(async () => {
        await client._switchDC(4);
        return false;
    });
    expect(await invoke(client, question())).toBe("elsewhere");
    expect([moves.mock.calls.length, elsewhere.mock.calls.length]).toEqual([1, 1]);
});
