import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { invoke } from "../../../../teleproto/client/rpc/invoke";
import type { MTProtoSender, RequestState } from "../../../../teleproto/network";
import { answering, refusal } from "../connected";

const forBusiness = (connectionId: string) => new Api.InvokeWithBusinessConnection({ connectionId, query: new Api.help.GetNearestDc() });

function answeringElsewhere(...answers: unknown[]) {
    const connection = answering(...answers);
    const { client } = connection;
    client.session.setDC(2, "127.0.0.1", 443);
    const elsewhere = vi.fn((state: RequestState) => state.resolve("elsewhere"));
    const opened = vi.spyOn(client._network, "getSession").mockReturnValue({ addStateToQueue: elsewhere, cancelRequest() {} } as never);
    return { ...connection, opened };
}

test("a request for a file is sent to the data center of the file", async () => {
    const { client, send, opened } = answeringElsewhere(refusal(303, "FILE_MIGRATE_4"));
    expect(await invoke(client, new Api.help.GetConfig())).toBe("elsewhere");
    expect([opened.mock.calls, send.mock.calls.length, client.session.dcId]).toEqual([[[4]], 1, 2]);
});

test("a program that brought its own connection, or asks for statistics, learns the data center", async () => {
    const isOwn = { sender: { addStateToQueue: (state: RequestState) => state.reject(refusal(303, "FILE_MIGRATE_4")) } as unknown as MTProtoSender, release() {} };
    for (const [name, own] of [["FILE_MIGRATE_4", isOwn], ["STATS_MIGRATE_4", undefined]] as const) {
        const { client, opened } = answeringElsewhere(refusal(303, name));
        await expect(invoke(client, new Api.help.GetConfig(), undefined, own)).rejects.toMatchObject({ errorMessage: name, newDc: 4 });
        expect(opened).not.toHaveBeenCalled();
    }
});

test("requests of a business connection go to its data center, the first one after a refusal", async () => {
    const { client, send, opened } = answeringElsewhere(refusal(303, "USER_MIGRATE_4"));
    for (let i = 0; i < 2; i++) expect(await invoke(client, forBusiness("shop"))).toBe("elsewhere");
    expect([send.mock.calls.length, opened.mock.calls, client.session.dcId]).toEqual([1, [[4], [4]], 2]);
});

test("the data center of a business connection is learned from whatever brings the connection", async () => {
    const connection = new Api.BotBusinessConnection({ connectionId: "cafe", userId: bigInt(7), dcId: 4, date: 1 });
    const news = [new Api.UpdateBotBusinessConnect({ connection, qts: 0 })];
    const updates = new Api.Updates({ updates: news, users: [], chats: [], date: 1, seq: 0 });
    const rest = { newMessages: [], newEncryptedMessages: [], otherUpdates: news, chats: [], users: [] };
    const missed = new Api.updates.Difference({ ...rest, state: new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 }) });
    for (const answer of [updates, missed]) {
        const { client, send } = answeringElsewhere(answer);
        await invoke(client, new Api.account.GetBotBusinessConnection({ connectionId: "cafe" }));
        expect(await invoke(client, forBusiness("cafe"))).toBe("elsewhere");
        expect(send).toHaveBeenCalledTimes(1);
    }
    const { client, send } = answeringElsewhere();
    client._receiveUpdate(updates);
    client._receiveUpdate(new Api.UpdateShort({ update: news[0], date: 1 }));
    expect([await invoke(client, forBusiness("cafe")), send.mock.calls.length]).toEqual(["elsewhere", 0]);
});

test("a request follows a move only as often as it may be sent", async () => {
    const refused = refusal(303, "FILE_MIGRATE_4");
    const { client, opened } = answeringElsewhere(refused);
    await expect(invoke(client, new Api.help.GetConfig(), undefined, undefined, { maxRetryCount: 0 })).rejects.toBe(refused);
    expect(opened).not.toHaveBeenCalled();
    const lost = answeringElsewhere(refused);
    lost.opened.mockReturnValue({ addStateToQueue: (state: RequestState) => state.reject(refusal(303, "FILE_MIGRATE_5")), cancelRequest() {} } as never);
    await expect(invoke(lost.client, new Api.help.GetConfig())).rejects.toMatchObject({ errorMessage: "FILE_MIGRATE_5" });
    expect(lost.opened).toHaveBeenCalledTimes(4);
});
