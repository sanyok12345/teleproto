import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { invoke } from "../../../teleproto/client/rpc/invoke";
import { answering, connected, refusal } from "./connected";

afterEach(() => void vi.useRealTimers());

const signedIn = (id: number, fields: object = {}) =>
    new Api.auth.Authorization({ user: new Api.User({ id: bigInt(id), accessHash: bigInt(1), self: true, ...fields }) });
const signIn = () => new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) });

test("affected messages count in the update sequence of their chat", async () => {
    const { client, send } = connected();
    const affected = vi.spyOn(client.updateManager, "applyAffected").mockImplementation(() => {});
    const id = { accessHash: bigInt(1) };
    const channel = new Api.InputPeerChannel({ channelId: bigInt(7), ...id });
    const user = new Api.InputPeerUser({ userId: bigInt(7), ...id });
    const run = (request: Api.AnyRequest, ptsCount: number) => {
        send.mockImplementationOnce((state) => state.resolve(new Api.messages.AffectedHistory({ pts: 50, ptsCount, offset: 0 })));
        return invoke(client, request);
    };
    await run(new Api.messages.UnpinAllMessages({ peer: channel }), 2);
    await run(new Api.messages.UnpinAllMessages({ peer: user }), 3);
    await run(new Api.channels.DeleteMessages({ channel: new Api.InputChannel({ channelId: bigInt(7), ...id }), id: [1] }), 4);
    await run(new Api.messages.UnpinAllMessages({ peer: channel }), 0);
    await run(new Api.InvokeWithoutUpdates({ query: new Api.messages.UnpinAllMessages({ peer: channel }) }), 5);
    await run(new Api.messages.DeleteSavedHistory({ peer: channel, maxId: 0 }), 6);
    await run(new Api.messages.DeleteSavedHistory({ parentPeer: channel, peer: user, maxId: 0 }), 7);
    expect(affected.mock.calls).toEqual([[50, 2, "7"], [50, 3, undefined], [50, 4, "7"], [50, 5, "7"], [50, 6, undefined], [50, 7, "7"]]);
});

test("only answers of the main connection move the updates of the account", async () => {
    const answer = new Api.messages.AffectedMessages({ pts: 50, ptsCount: 1 });
    const read = () => new Api.messages.ReadMessageContents({ id: [1] });
    const { client, send } = connected();
    send.mockImplementation((state) => state.resolve(answer));
    const affected = vi.spyOn(client.updateManager, "applyAffected").mockImplementation(() => {});
    vi.spyOn(client._network, "getSession").mockReturnValue(client._sender as never);
    await invoke(client, read(), undefined, client._sender);
    await invoke(client, read(), undefined, { sender: client._sender!, release() {} });
    expect(affected).not.toHaveBeenCalled();
    await invoke(client, read());
    expect(affected).toHaveBeenCalledTimes(1);
});

test("every way to sign in tells whose account it is", async () => {
    const authorization = signedIn(5, { bot: true, premium: true });
    for (const answer of [authorization, new Api.auth.LoginTokenSuccess({ authorization }), new Api.auth.SentCodeSuccess({ authorization })]) {
        const { client, send } = connected();
        send.mockImplementationOnce((state) => state.resolve(answer));
        await invoke(client, signIn());
        expect([client._selfInputPeer?.userId.toString(), client._bot, client._premium]).toEqual(["5", true, true]);
        send.mockImplementation(() => expect.fail("the account is known already"));
        expect((await client.getMe(true)).userId.toString()).toBe("5");
    }
});

test("another account does not go on from the state of the one before", async () => {
    for (const [next, isKept] of [[5, true], [6, false]] as const) {
        const { client, send } = answering(signedIn(5), signedIn(next));
        vi.spyOn(client, "_reloadConfig").mockResolvedValue();
        await invoke(client, signIn());
        const reset = vi.spyOn(client.updateManager, "reset");
        client._entityCache.add([new Api.User({ id: bigInt(9), accessHash: bigInt(1) })]);
        await invoke(client, signIn());
        expect([reset.mock.calls.length, client._entityCache.size > 0]).toEqual([isKept ? 0 : 1, isKept]);
        expect(send).toHaveBeenCalledTimes(2);
    }
});

test("a watched channel is polled on after another account has signed in", async () => {
    vi.useFakeTimers();
    const channel = new Api.InputPeerChannel({ channelId: bigInt(7), accessHash: bigInt(3) });
    let polls = 0;
    const { client, send } = connected();
    let account = 5;
    send.mockImplementation((state) => {
        const { className } = state.request as { className: string };
        if (className === "auth.ImportLoginToken") return state.resolve(signedIn(account));
        if (className === "updates.GetState") return state.resolve(new Api.updates.State({ pts: 1, qts: 0, date: 1, seq: 0, unreadCount: 0 }));
        if (className !== "updates.GetChannelDifference") return state.reject(refusal(400, "METHOD_INVALID"));
        polls++;
        state.resolve(new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 10, timeout: 1 }));
    });
    client.updateManager.start();
    await invoke(client, signIn());
    const stop = client.updates.watch(channel, () => {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(polls).toBeGreaterThan(3);
    account = 6;
    await invoke(client, signIn());
    polls = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect([polls > 3, client.updates.watched]).toEqual([true, ["7"]]);
    stop();
    client.updateManager.stop();
});

test("an account that answers again gets its updates back", async () => {
    const state = new Api.updates.State({ pts: 1, qts: 0, date: 1, seq: 0, unreadCount: 0 });
    for (const [answer, isResumed] of [[state, true], [new Api.updates.DifferenceEmpty({ date: 1, seq: 1 }), false]] as const) {
        const { client } = answering(answer);
        client.updateManager.wasSignedIn = true;
        client.updates._suspendAuthorization(refusal(401, "SESSION_REVOKED"));
        await invoke(client, new Api.updates.GetState());
        expect(client.updates.authorizationError === undefined).toBe(isResumed);
    }
});

test("a login lost while running is reported once", async () => {
    for (const [code, name, isLost] of [[401, "SESSION_REVOKED", true], [401, "ACTIVE_USER_REQUIRED", false], [406, "AUTH_KEY_DUPLICATED", true], [401, "SESSION_PASSWORD_NEEDED", false], [500, "INTERNAL", false]] as const) {
        const { client } = answering();
        const reported = vi.fn(async () => {});
        client.onError = reported;
        client.updateManager.wasSignedIn = true;
        expect(client.updates._suspendAuthorization(refusal(code, name))).toBe(isLost);
        client.updates._suspendAuthorization(refusal(code, name));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reported).toHaveBeenCalledTimes(isLost ? 1 : 0);
    }
});

test("a chat named inside the answer of a request is remembered, whatever the session of the program does", async () => {
    const joined = new Api.Channel({ id: bigInt(7), accessHash: bigInt(3), title: "x", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const updates = new Api.Updates({ updates: [], users: [], chats: [joined], date: 1, seq: 0 });
    const { client } = answering(new Api.messages.InvitedUsers({ updates, missingInvitees: [] }));
    vi.spyOn(client.session, "processEntities").mockRejectedValue(new Error("EROFS"));
    await invoke(client, new Api.help.GetConfig());
    expect(client._entityCache.size).toBe(1);
});
