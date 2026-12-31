import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import { ConnectThrottle, Dcenter, MTProtoSender, RequestState, Session, UpdateConnectionState, type SessionOptions } from "../../../teleproto/network";
import { FakeServer, futureSalt, knownKey, transportError } from "../../network/fakeServer";
import { KeyServer } from "../../network/keyServer";
import { answersQuestions, client, logger, NOW, outcome, pass, question, refuse, settle, stopTheClock } from "../../network/openSession";

stopTheClock();

async function openSender(options: Partial<SessionOptions> = {}, authKey: AuthKey | undefined = knownKey(), server = new FakeServer()) {
    server.answer = answersQuestions;
    const sender = new MTProtoSender(authKey, { logger, dcId: 2, client: client as never, isMainSender: true, ...options });
    return { server, sender, connect: () => sender.connect(server.connection()) };
}

test("a sender tells in what state it is", async () => {
    const { server, sender, connect } = await openSender();
    const states = () => [sender.lifecycle, sender.isConnected(), sender.isConnecting, sender.isReconnecting, sender.userDisconnected, sender._disconnected];
    const seen = [states()];
    const connecting = connect();
    seen.push(states());
    await pass(10);
    seen.push([await connecting, ...states()]);
    server.accept = refuse;
    server.drop();
    await pass(10);
    seen.push(states());
    await sender.disconnect();
    seen.push(states());
    expect(seen).toEqual([
        ["disconnected", false, false, false, false, true],
        ["connecting", false, true, false, false, true],
        [true, "connected", true, false, false, false, false],
        ["reconnecting", false, false, true, false, true],
        ["dead", false, false, false, true, true],
    ]);
    expect([sender instanceof Session, sender.dcId, sender.isMain, sender.log === logger]).toEqual([true, 2, true, true]);
});

test("the requests on their way can be seen with the IDs of their messages", async () => {
    const { server, sender, connect } = await openSender();
    void connect();
    await pass(10);
    server.answer = () => undefined;
    expect([sender.hasPendingWork, sender.pending.size]).toEqual([false, 0]);
    const states = [new RequestState(question()), new RequestState(question())];
    for (const state of states) sender.addStateToQueue(state);
    expect([sender.hasPendingWork, sender.pending.size]).toEqual([true, 0]);
    await pass(10);
    server.tell(new Api.MsgsAck({ msgIds: [states[0].msgId!] }));
    await pass(10);
    const [first, second] = server.seen("help.GetNearestDc");
    expect([`${states[0].msgId}`, `${states[0].containerId}`, states[0].acknowledged, states[1].acknowledged]).toEqual([`${first.msgId}`, `${first.container}`, true, false]);
    const pending = sender.pending.get(second.msgId)!;
    expect([pending.request, `${pending.msgId}`, Math.round(pending.sentAt! / 1000)]).toEqual([states[1].request, `${second.msgId}`, NOW]);
    expect(sender.pending.takeMessage(first.container!)).toHaveLength(2);
    for (const { promise } of states) promise.catch(() => {});
    await sender.disconnect();
});

test("a cancelled request lets those that wait for it go", async () => {
    const { sender, connect } = await openSender();
    void connect();
    const [first, second] = [new RequestState(question()), new RequestState(question())];
    second.after = first;
    sender.addStateToQueue(first);
    sender.cancelRequest(first, new Error("enough"));
    await second.isReady();
    sender.addStateToQueue(second);
    await pass(10);
    expect([first.cancelled, await outcome(first.promise), await outcome(second.promise)]).toEqual([true, "Error: enough", "NearestDc"]);
    await sender.disconnect();
});

test("a salt given before the connection is used from the first packet on, and later ones at once", async () => {
    const { server, sender, connect } = await openSender();
    expect(sender.state.salt.isZero()).toBe(true);
    server.offeredSalts = () => [];
    sender.setSalt(bigInt(12));
    const connecting = connect();
    await pass(10);
    await connecting;
    sender.state.salt = bigInt(13);
    void sender.send(question());
    await pass(10);
    expect([server.salts[0], server.seen("help.GetNearestDc")[0].salt, sender.state.salt.toJSNumber()]).toEqual([12n, 13n, 13]);
    await sender.disconnect();
});

test("a sender starts with the salt of its data center and leaves its own there", async () => {
    const dcenter = new Dcenter(2, knownKey());
    expect(dcenter.salt.isZero()).toBe(true);
    dcenter.updateSalt(undefined);
    dcenter.updateSalt(bigInt(12));
    const { server, sender, connect } = await openSender({ dcenter }, dcenter.authKey);
    server.offeredSalts = () => [futureSalt(5, NOW - 1, NOW + 5000)];
    void connect();
    void sender.send(question());
    await pass(10);
    expect([dcenter.salt.toJSNumber(), server.salts[0], sender.authKey === dcenter.authKey]).toEqual([5, 12n, true]);
    await sender.disconnect();
});

test("a key given beside a data center shares its salts, unless it is another key", async () => {
    const other = new AuthKey();
    await other.setKey(Buffer.alloc(256, 7));
    const salts = async (dcenter: Dcenter, key: AuthKey) => {
        dcenter.updateSalt(bigInt(12));
        const { server, sender, connect } = await openSender({ dcenter }, key);
        server.offeredSalts = () => [futureSalt(5, NOW - 1, NOW + 5000)];
        void connect();
        await pass(10);
        await sender.disconnect();
        return [server.salts[0] === 12n, dcenter.salt.toJSNumber(), sender.authKey.equals(key)];
    };
    expect(await salts(new Dcenter(2, knownKey()), knownKey())).toEqual([true, 5, true]);
    expect(await salts(new Dcenter(2), knownKey())).toEqual([true, 5, true]);
    expect(await salts(new Dcenter(2, other), knownKey())).toEqual([false, 12, true]);
});

test("the introduction of the client can be asked for and switched off", async () => {
    const { server, sender, connect } = await openSender();
    expect(sender._needsInitConnection).toBe(true);
    void connect();
    const ask = async () => {
        const asked = sender.send(question());
        await pass(5);
        await asked;
        return server.seen("help.GetNearestDc").at(-1)!.hasHeader;
    };
    const seen = [await ask()];
    await pass(4000);
    seen.push(await ask(), sender._needsInitConnection);
    sender.requireInit();
    seen.push(await ask());
    sender._needsInitConnection = false;
    seen.push(await ask());
    sender._needsInitConnection = true;
    expect([...seen, await ask()]).toEqual([true, false, false, true, false, true]);
    await sender.disconnect();
});

test("the receiver of the updates can be changed while the sender runs", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const { server, sender, connect } = await openSender({ updateCallback: first });
    void connect();
    await pass(10);
    expect([sender._updateCallback, first.mock.calls.length]).toEqual([first, 1]);
    sender._updateCallback = second;
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(5000);
    expect([first.mock.calls.length, second.mock.calls.length, second.mock.calls[0][0]._buildInitConnection]).toEqual([1, 1, client._buildInitConnection]);
    expect(Math.round(sender.lastReadAt / 1000)).toBe(NOW);
    await sender.disconnect();
    expect(second.mock.calls.at(-1)![1]).toEqual(new UpdateConnectionState(UpdateConnectionState.disconnected));
});

test("the pauses of the program hold back the attempts to connect", async () => {
    const throttle = new ConnectThrottle();
    for (let i = 0; i < 3; i++) throttle.attempt();
    const { server, sender, connect } = await openSender({ throttle });
    void connect();
    await pass(7900);
    expect(server.dialed).toEqual([]);
    await pass(200);
    expect([server.dialed.length, sender.isConnected()]).toEqual([1, true]);
    await sender.disconnect();
});

test("a sender that was told to bind a temporary key does so", async () => {
    const server = new FakeServer();
    server.keyServer = await KeyServer.create();
    const dcenter = Object.assign(new Dcenter(2, knownKey()), { findServerKey: server.keyServer.findKey });
    const tempBinding = { permAuthKey: dcenter.authKey, dcParam: -2, expiresIn: 86_000, onFailed: vi.fn() };
    const { sender, connect } = await openSender({ dcenter, tempBinding, isMainSender: false, purpose: "download" }, new AuthKey(), server);
    void connect();
    const asked = sender.send(question());
    await pass(1100);
    const [binding] = server.seen("auth.BindTempAuthKey");
    expect([await outcome(asked), `${binding.request.permAuthKeyId}`, server.seen("help.GetNearestDc")[0].keyId === binding.keyId]).toEqual(["NearestDc", `${knownKey().keyId}`, true]);
    expect(server.keyServer.inner[0]).toMatchObject({ className: "PQInnerDataTempDc", dc: -2 });
    await sender.disconnect();
});

test("a sender without a key makes one", async () => {
    const server = new FakeServer();
    server.keyServer = await KeyServer.create();
    const authKeyCallback = vi.fn();
    const dcenter = Object.assign(new Dcenter(2), { findServerKey: server.keyServer.findKey });
    const { sender, connect } = await openSender({ dcenter, authKeyCallback }, dcenter.authKey, server);
    expect(new MTProtoSender(undefined, { logger, dcId: 2, client: client as never, isMainSender: true }).authKey.getKey()).toBeUndefined();
    void connect();
    await pass(1100);
    expect([sender.isConnected(), sender.authKey.getKey(), authKeyCallback.mock.calls]).toEqual([true, server.keyServer.keys[0], [[sender.authKey, 2]]]);
    server.drop(transportError(-429));
    await sender.disconnect();
    await settle();
    expect([server.open, vi.getTimerCount()]).toEqual([0, 0]);
});
