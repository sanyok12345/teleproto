import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../../teleproto";
import { TypeNotFoundError } from "../../../teleproto/errors";
import { ServerClock } from "../../../teleproto/network/mtproto/clock/ServerClock";
import { MemorySession } from "../../../teleproto/sessions";
import { container, FakeServer, rpcResult } from "../fakeServer";
import { answersQuestions, NOW, openSession, outcome, pass, question, stopTheClock } from "../openSession";

stopTheClock();

const update = new Api.UpdatesTooLong().getBytes();
const unknown = Buffer.from("78563412", "hex");
const idAt = (seconds: number, low = 10_001) => bigInt(NOW + seconds).shiftLeft(32).plus(low);

async function listening(...[options, setting]: Parameters<typeof openSession>) {
    const opened = await openSession(options, setting);
    const { server, told } = opened;
    await pass(10);
    /** Sends messages and tells what became of the updates in them, of the connection and of the session. */
    const consequences = async (...messages: [msgId: bigInt.BigInteger, body?: Buffer][]) => {
        for (const [msgId, body = update] of messages) server.push(body, msgId);
        await pass(1100);
        const { session } = server.requests.at(-1)!;
        return { updates: told.filter((event) => event === "UpdatesTooLong").length, connections: server.dialed.length, isSameSession: session === server.requests[0].session };
    };
    return { ...opened, consequences };
}

test.each<[string, [bigInt.BigInteger, Buffer?][]]>([
    ["with an even ID", [[idAt(1, 2)]]],
    ["more than 300 seconds old", [[idAt(-301)]]],
    ["that was damaged", [[idAt(1), container([{ msgId: idAt(1, 5), body: update }]).subarray(0, 20)]]],
    ["that answers no request at all", [[idAt(1), rpcResult(bigInt(0), update)]]],
])("a message %s costs the connection and is not handled", async (_what, messages) => {
    const { consequences } = await listening({ isMainSender: false });
    expect(await consequences(...messages)).toEqual({ updates: 0, connections: 2, isSameSession: true });
});

test("a message for another session costs the connection", async () => {
    const { server, session, consequences } = await listening();
    server["links"].at(-1)!.sessionId = Buffer.alloc(8, 1);
    server.push(update);
    await pass(1100);
    expect([await consequences(), session.isConnected()]).toEqual([{ updates: 0, connections: 2, isSameSession: true }, true]);
});

test("a packet of another key costs the connection, not the key", async () => {
    const authKeyCallback = vi.fn();
    const { server, session, dc } = await listening({ authKeyCallback });
    server.refusal = Buffer.alloc(56, 1);
    const asked = session.send(question());
    await pass(20_000);
    expect(server.dialed.length).toBeGreaterThan(3);
    server.refusal = undefined;
    await pass(20_000);
    expect([await outcome(asked), authKeyCallback.mock.calls.length, !!dc.authKey.getKey()]).toEqual(["NearestDc", 0, true]);
});

test("a message that is nearly too old is handled", async () => {
    const { consequences } = await listening({ isMainSender: false });
    expect(await consequences([idAt(-299)])).toEqual({ updates: 1, connections: 1, isSameSession: true });
});

test("a connection that is being replaced takes nothing more, the next one gets it", async () => {
    const { server, session, told } = await openSession();
    await pass(10);
    const msgId = server.nextId();
    server.push(update, msgId);
    session.reconnect();
    await pass(1100);
    expect(told).not.toContain("UpdatesTooLong");
    server.push(update, msgId);
    await pass(5);
    expect(told.at(-1)).toBe("UpdatesTooLong");
});

test("a repeated message is only confirmed, again and again", async () => {
    const { server, consequences } = await listening({ isMainSender: false });
    expect(await consequences([idAt(0)], [idAt(1)], [idAt(0)])).toEqual({ updates: 2, connections: 1, isSameSession: true });
    await pass(31_000);
    expect(server.seen("MsgsAck")[0].request.msgIds.map(String)).toEqual([idAt(0), idAt(1), idAt(0)].map(String));
});

test("a message that comes just before the connection is lost is confirmed over the next one, unless a new session begins there", async () => {
    const { server, session } = await listening();
    const confirmed = () => server.seen("MsgsAck").flatMap(({ request }) => request.msgIds.map(String));
    server.push(update, idAt(0));
    server.drop();
    await pass(1100);
    expect(confirmed()).toEqual([`${idAt(0)}`]);
    server.push(update, idAt(1));
    session.restartSession();
    await pass(40_000);
    expect(confirmed()).not.toContain(`${idAt(1)}`);
});

test("a message older than all the known ones starts a new session, which knows none, and so does such an update in a container", async () => {
    const nothing = new Api.MsgsAck({ msgIds: [] }).getBytes();
    const packets = await listening({ isMainSender: false });
    const known = Array.from({ length: 1000 }, (_, index): [bigInt.BigInteger, Buffer] => [idAt(1, 4 * index + 1), nothing]);
    expect(await packets.consequences(...known, [idAt(-1)])).toEqual({ updates: 0, connections: 2, isSameSession: false });
    expect(await packets.consequences([idAt(-1)])).toEqual({ updates: 1, connections: 2, isSameSession: false });
    const updates = await listening({ isMainSender: false });
    const messages = Array.from({ length: 1000 }, (_, index) => ({ msgId: idAt(1, 4 * index + 1), body: update }));
    expect(await updates.consequences([idAt(2), container(messages)])).toEqual({ updates: 1000, connections: 1, isSameSession: true });
    expect(await updates.consequences([idAt(3), container([{ msgId: idAt(-1), body: update }])])).toEqual({ updates: 1000, connections: 2, isSameSession: false });
    expect(await updates.consequences([idAt(4), container([{ msgId: idAt(-1), body: update }])])).toEqual({ updates: 1001, connections: 2, isSameSession: false });
});

test("a program that turned the checks off gets every message", async () => {
    const { consequences } = await listening({ securityChecks: false, isMainSender: false });
    expect(await consequences([idAt(1, 2)], [idAt(-1000)], [idAt(500)])).toEqual({ updates: 3, connections: 1, isSameSession: true });
});

test("the checks are on unless the program says otherwise", () => {
    const checks = (securityChecks?: boolean) => new TelegramClient(new MemorySession(), 1, "hash", { securityChecks })._securityChecks;
    expect([checks(), checks(true), checks(false)]).toEqual([true, true, false]);
});

test("an update that cannot be read harms no other message, and the program hears of it", async () => {
    const onUnreadable = vi.fn();
    const { server, session } = await listening({ onUnreadable });
    server.answer = (request, msgId) => {
        if (request instanceof Api.help.GetNearestDc) server.push(container([{ msgId: server.nextId(), body: unknown }, { msgId: server.nextId(), body: rpcResult(msgId, answersQuestions(request)!.getBytes()) }]), server.nextId(), 0);
        return undefined;
    };
    const asked = session.send(question());
    await pass(10);
    expect([await outcome(asked), onUnreadable.mock.calls.map(([error]) => error instanceof TypeNotFoundError), server.dialed.length]).toEqual(["NearestDc", [true], 1]);
});

test("an answer that cannot be read fails its request only", async () => {
    const { server, session } = await listening();
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? { getBytes: () => unknown } : undefined);
    const failing = session.send(question());
    await pass(10);
    await expect(failing).rejects.toBeInstanceOf(TypeNotFoundError);
    server.answer = answersQuestions;
    const asked = session.send(question());
    await pass(10);
    expect([await outcome(asked), server.dialed.length]).toEqual(["NearestDc", 1]);
});

test("large answers to questions nobody has asked cost the connection at some point", async () => {
    const { server } = await listening();
    const send = async () => {
        server.push(rpcResult(server.nextId(), Buffer.concat([unknown, Buffer.alloc(100_000)])));
        await pass(1100);
        return server.dialed.length;
    };
    expect([await send(), await send(), await send()]).toEqual([1, 1, 2]);
});

test("updates are taken from every session, but not from a content server", async () => {
    for (const [purpose, consequence] of [["download", { updates: 1, connections: 1 }], ["content", { updates: 0, connections: 2 }]] as const) {
        const { consequences } = await listening({ purpose, isMainSender: false });
        expect(await consequences([idAt(1)])).toMatchObject(consequence);
    }
});

test("a client with a wrong clock learns the time once for all its sessions", async () => {
    const server = new FakeServer();
    const nextId = server.nextId.bind(server);
    server.nextId = () => nextId().minus(bigInt(3600).shiftLeft(32));
    const clock = new ServerClock();
    const lead = async () => {
        const { session } = await openSession({ clock }, { server });
        void session.send(question());
        await pass(10);
        return server.requests.at(-1)!.msgId.shiftRight(32).toJSNumber() - NOW;
    };
    server.answer = answersQuestions;
    expect([await lead(), await lead()]).toEqual([0, -3600]);
});

test("the program knows when the last packet came", async () => {
    const { session, server } = await listening();
    const seconds = () => Math.round(session["parts"].events.lastReadAt / 1000) - NOW;
    await pass(5000);
    expect(seconds()).toBe(0);
    server.push(update);
    await pass(10);
    expect(seconds()).toBe(5);
});
