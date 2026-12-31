import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";
import { rpcResult, yes } from "../fakeServer";
import { knownSalts, message, nearest, openSession, outcome, pass, question, stopTheClock } from "../openSession";

stopTheClock();
afterEach(() => void vi.unstubAllGlobals());

const noise = (size: number) => Buffer.from(Array.from({ length: size }, () => Math.random() * 256));
const filePart = (size: number) => new Api.upload.SaveFilePart({ fileId: bigInt(1), filePart: 0, bytes: noise(size) });

async function connected(...setting: Parameters<typeof openSession>) {
    const opened = await openSession(...setting);
    await pass(10);
    opened.server.forgetWhatWasSeen();
    return opened;
}

test("everything asked in one turn of the event loop shares a packet, what is asked later gets the next one", async () => {
    const { server, session } = await connected();
    server.answer = () => undefined;
    void session.send(question());
    await undefined;
    void session.send(new Api.help.GetConfig());
    expect(server.packets).toEqual([]);
    await pass(0);
    void session.send(new Api.help.GetAppConfig({ hash: 0 }));
    await pass(0);
    expect(server.packets).toEqual([["help.GetNearestDc", "help.GetConfig"], ["help.GetAppConfig"]]);
});

test.each([
    ["", {}],
    [", not even in a page in the background", { document: { hidden: true }, setImmediate: undefined }],
])("a request waits for no timer%s", async (_where, globals) => {
    vi.useRealTimers();
    const wait = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (callback: () => void, ms = 0) => wait(callback, Math.max(1000, ms)));
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
    const startedAt = performance.now();
    const { session, connecting } = await openSession();
    await connecting;
    for (let i = 0; i < 5; i++) expect(await session.send(question())).toBeInstanceOf(Api.NearestDc);
    expect(performance.now() - startedAt).toBeLessThan(900);
    await session.disconnect();
});

test("the first packet of a connection takes everything that waits and a ping", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    for (let i = 0; i < 2; i++) void session.send(question());
    await pass(0);
    expect(server.packets).toEqual([["help.GetNearestDc", "help.GetNearestDc", "PingDelayDisconnect"]]);
    const [first, second, ping] = server.requests;
    expect([first.seqNo, second.seqNo, ping.seqNo]).toEqual([1, 3, 4]);
    const pingedAt = Number(BigInt(ping.request.pingId.toString()) >> 32n);
    expect([Math.abs(pingedAt - Date.now() / 1000) < 2, ping.request.pingId.lesser(ping.msgId)]).toEqual([true, true]);
});

test("everything that has arrived is read before the next packet leaves", async () => {
    const { server } = await connected();
    for (let i = 0; i < 250; i++) server.push(new Api.UpdatesTooLong().getBytes());
    await pass(1);
    expect([server.packets, server.requests[0].request.msgIds.length]).toEqual([[["MsgsAck"]], 250]);
});

test("a refused packet repeats its ping at once and its requests one turn later, but not its receipts", async () => {
    const { server, session } = await connected({ client: { _isOnline: () => true } as never }, { salts: knownSalts() });
    await pass(1500);
    server.isSilent = true;
    server.push(new Api.UpdatesTooLong().getBytes());
    void session.send(question());
    await pass(5);
    expect(server.packets).toEqual([["help.GetNearestDc", "MsgsAck", "PingDelayDisconnect"]]);
    server.isSilent = false;
    const badMsgId = server.requests[0].container!;
    server.tell(new Api.BadServerSalt({ badMsgId, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(7) }));
    await pass(5);
    expect(server.packets.slice(1)).toEqual([["GetFutureSalts", "PingDelayDisconnect"], ["help.GetNearestDc"]]);
});

test("at most 1024 requests are on their way, the others take the places of the answered ones", async () => {
    const { server, session } = await connected();
    server.answer = () => undefined;
    for (let i = 0; i < 1100; i++) void session.send(question());
    await pass(5);
    expect(server.packets.map((names) => names.filter((name) => name === "help.GetNearestDc").length)).toEqual([1000, 24]);
    for (const { msgId } of server.requests.slice(0, 30)) server.push(rpcResult(msgId, nearest().getBytes()));
    await pass(5);
    expect(server.seen("help.GetNearestDc")).toHaveLength(1054);
});

test("thousands of requests share few packets, and all are answered", async () => {
    const { server, session } = await connected();
    const asked = Promise.all(Array.from({ length: 5000 }, () => session.send(question())));
    await pass(50);
    expect([(await asked).length, server.packets.length <= 14]).toEqual([5000, true]);
});

test("a packet takes no request after 32 KB, the next one leaves right behind it", async () => {
    const { server, session } = await connected();
    for (let i = 0; i < 3; i++) void session.send(filePart(40_000));
    for (let i = 0; i < 3; i++) void session.send(filePart(20_000));
    await pass(0);
    const parts = server.packets.map((names) => names.filter((name) => name === "upload.SaveFilePart").length);
    expect(parts).toEqual([1, 1, 1, 2, 1]);
});

test("a file part of 512 KB arrives as it was", async () => {
    const { server, session } = await connected();
    server.answer = () => yes;
    const bytes = noise(512 * 1024);
    const sent = session.send(new Api.upload.SaveBigFilePart({ fileId: bigInt(1), filePart: 0, fileTotalParts: 1, bytes }));
    await pass(5);
    expect(await sent).toBe(true);
    expect(server.seen("upload.SaveBigFilePart")[0].request.bytes).toEqual(bytes);
});

test("users compress requests from 128 bytes on, bots from 1024", async () => {
    const compressed = async (_bot: boolean) => {
        const { server, session } = await connected({ client: { _bot } as never });
        for (const length of [50, 500, 2000]) void session.send(message("x".repeat(length)));
        await pass(5);
        return server.seen("messages.SendMessage").map(({ isCompressed }) => isCompressed);
    };
    expect([await compressed(false), await compressed(true)]).toEqual([[false, true, true], [false, false, true]]);
});

test("a request that cannot be packed fails alone", async () => {
    const { server, session } = await connected();
    const broken = new RequestState(question());
    broken.body = () => {
        throw new Error("no body");
    };
    session.addStateToQueue(broken);
    const [tooBig, other] = [session.send(filePart(1_050_000)), session.send(question())];
    await pass(5);
    expect(await Promise.all([broken.promise, tooBig, other].map(outcome))).toEqual([
        "Error: no body",
        expect.stringMatching(/^Error: upload\.SaveFilePart payload of \d+ bytes is too big$/),
        "NearestDc",
    ]);
    expect([server.packets.length, server.dialed.length]).toEqual([1, 0]);
});
