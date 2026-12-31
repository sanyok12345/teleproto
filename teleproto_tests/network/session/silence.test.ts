import { randomBytes } from "node:crypto";
import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import type { SessionOptions } from "../../../teleproto/network/session/SessionOptions";
import { answersQuestions, openSession, outcome, pass, question, stopTheClock } from "../openSession";

stopTheClock();

const ONLINE = { client: { _isOnline: () => true } as never };
const MINUTE = 60_000;

/** An open session, and the seconds between its pings. */
async function running(options: Partial<SessionOptions> = {}) {
    const opened = await openSession(options);
    const { server } = opened;
    const pingedAt: number[] = [];
    server.answer = (request) => {
        if (request instanceof Api.PingDelayDisconnect) pingedAt.push(performance.now());
        return answersQuestions(request);
    };
    await pass(10);
    pingedAt.length = 0;
    const pauses = () => pingedAt.slice(1).map((at, index) => Math.round((at - pingedAt[index]) / 100) / 10);
    return { ...opened, pingedAt, pauses };
}

test("an idle session is pinged about once a minute, one that is online every two seconds", async () => {
    const idle = await running();
    await pass(10 * MINUTE);
    expect([idle.pingedAt.length === 9 || idle.pingedAt.length === 10, idle.pauses().every((pause) => pause >= 60 && pause <= 65.1)]).toEqual([true, true]);
    const online = await running(ONLINE);
    await pass(11_000);
    expect(online.pauses()).toEqual([2, 2, 2, 2]);
    expect([idle, online].map(({ server }) => server.seen("PingDelayDisconnect").at(-1)!.request.disconnectDelay)).toEqual([expect.toSatisfy((delay) => delay >= 137 && delay <= 142), 7]);
});

test("a user who asks now and then needs no more pings than an idle one", async () => {
    const { session, pingedAt, server } = await running();
    for (let i = 0; i < 120; i++) {
        void session.send(question());
        await pass(5000);
    }
    expect([pingedAt.length <= 18, server.dialed.length]).toEqual([true, 1]);
});

test("an idle line that dies is noticed after two minutes, one with a request after three seconds", async () => {
    const { server, session } = await running();
    server.isSilent = true;
    await pass(134_000);
    expect(server.dialed).toHaveLength(1);
    await pass(8000);
    expect(server.dialed.length).toBeGreaterThan(1);
    server.isSilent = false;
    await pass(3 * MINUTE);
    server.forgetWhatWasSeen();
    server.isSilent = true;
    server.accept = () => void (server.isSilent = false);
    const asked = session.send(question());
    await pass(2950);
    expect(server.dialed).toEqual([]);
    await pass(100);
    expect([server.dialed.length, await outcome(asked)]).toEqual([1, "NearestDc"]);
});

test("a line that dies before the socket has taken a packet is noticed as well", async () => {
    const { server, session } = await running();
    session.connection!.send = () => new Promise(() => {});
    const asked = session.send(question());
    await pass(2950);
    expect(server.dialed).toHaveLength(1);
    await pass(100);
    expect([server.dialed.length, await outcome(asked)]).toEqual([2, "NearestDc"]);
});

test("a line that dies while the account is online is noticed after five seconds", async () => {
    const { server } = await running(ONLINE);
    await pass(3000);
    server.isSilent = true;
    await pass(3800);
    expect(server.dialed).toHaveLength(1);
    await pass(1300);
    expect(server.dialed.length).toBeGreaterThan(1);
});

test("a file part gets the time that a slow line needs to send it", async () => {
    const { server, session } = await running({ ...ONLINE, isMainSender: false });
    server.isSilent = true;
    session.send(new Api.upload.SaveBigFilePart({ fileId: bigInt(1), filePart: 1, fileTotalParts: 2, bytes: randomBytes(64 * 1024) })).catch(() => {});
    await pass(9200);
    expect(server.dialed).toHaveLength(1);
    await pass(300);
    expect(server.dialed).toHaveLength(2);
});

test("an account that comes online is watched closely at once, and one that goes offline no longer", async () => {
    let isOnline = false;
    const { server, session, pingedAt, pauses } = await running({ client: { _isOnline: () => isOnline } as never });
    await pass(20_000);
    expect(pingedAt).toEqual([]);
    isOnline = true;
    session.wake();
    await pass(6500);
    expect(pauses()).toEqual([2, 2, 2]);
    isOnline = false;
    await pass(3000);
    pingedAt.length = 0;
    await pass(50_000);
    expect(pingedAt).toEqual([]);
    server.push(new Api.UpdatesTooLong().getBytes());
    isOnline = true;
    await pass(4500);
    expect(pauses()).toEqual([2, 2]);
});

test("a server that thinks for half a minute keeps its connection", async () => {
    const { server, session } = await running();
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? new Promise((resolve) => setTimeout(() => resolve(answersQuestions(request)), 30_000)) : undefined);
    const asked = session.send(question());
    await pass(31_000);
    expect([await outcome(asked), server.dialed.length]).toEqual(["NearestDc", 1]);
});

test("an answer that trickles in for a minute keeps its connection", async () => {
    const { server, session } = await running();
    server.isSilent = true;
    void session.send(question()).catch(() => {});
    const socket = session.connection!.socket as { bytesAt?: number };
    for (let i = 0; i < 120; i++) {
        socket.bytesAt = performance.now();
        await pass(500);
    }
    expect(server.dialed).toHaveLength(1);
    await pass(20_000);
    expect(server.dialed.length).toBeGreaterThan(1);
});

test.each([
    ["was not answered", false],
    ["was only confirmed", true],
])("a request that %s for a minute costs the connection and is asked about on the next one", async (_what, isConfirmed) => {
    const { server, session } = await running();
    server.answer = () => undefined;
    void session.send(question()).catch(() => {});
    await pass(10);
    const [{ msgId }] = server.seen("help.GetNearestDc");
    if (isConfirmed) server.tell(new Api.MsgsAck({ msgIds: [msgId] }));
    await pass(55_000);
    expect(server.dialed).toHaveLength(1);
    await pass(15_000);
    expect([server.dialed.length, server.seen("MsgsStateReq")[0]?.request.msgIds.map(String)]).toEqual([2, [`${msgId}`]]);
});

test("a server that says nothing about lost requests for a minute gets another connection", async () => {
    const { server, session } = await running();
    server.answer = (request) => (request instanceof Api.MsgsStateReq ? new Promise(() => {}) : undefined);
    void session.send(question()).catch(() => {});
    await pass(10);
    server.drop();
    await pass(1100);
    expect(server.dialed).toHaveLength(2);
    await pass(130_000);
    expect(server.dialed.length).toBeGreaterThan(2);
});

test("changes of the date neither stop the pings nor hide a dead line", async () => {
    const { server, session, pauses } = await running(ONLINE);
    vi.setSystemTime(Date.now() - 3_600_000);
    await pass(7000);
    expect([pauses(), server.dialed.length]).toEqual([[2, 2], 1]);
    const asked = session.send(question());
    await pass(1100);
    expect(await outcome(asked)).toBe("NearestDc");
    server.isSilent = true;
    await pass(6000);
    expect(server.dialed.length).toBeGreaterThan(1);
});

test("after the computer has slept one ping decides about the connection", async () => {
    const { server } = await running();
    const sleep = async () => {
        vi.setSystemTime(Date.now() + 600_000);
        await pass(12_100);
    };
    await sleep();
    expect([server.dialed.length, server.names().filter((name) => name === "PingDelayDisconnect").length]).toEqual([1, 2]);
    server.isSilent = true;
    await sleep();
    expect(server.dialed.length).toBeGreaterThan(1);
});

test("a program that was blocked for ten seconds keeps its connection if the server still answers, and stays calm for a while", async () => {
    const { server, session, pauses, pingedAt } = await running(ONLINE);
    await pass(4500);
    const asked = session.send(question());
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => clock() + 10_000);
    vi.setSystemTime(Date.now() + 10_000);
    await pass(2100);
    expect([server.dialed.length, session.lifecycle, await outcome(asked)]).toEqual([1, "connected", "NearestDc"]);
    pingedAt.length = 0;
    await pass(85_000);
    expect(pingedAt.length).toBeLessThan(3);
    await pass(10_000);
    expect(pauses().at(-1)).toBe(2);
});

test("a request made in the moment a line is found dead leaves over the next one", async () => {
    const { server, session } = await running(ONLINE);
    await pass(4500);
    server.isSilent = true;
    const asked = [session.send(question())];
    await pass(100);
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => clock() + 10_000);
    asked.push(session.send(question()));
    server.accept = () => void (server.isSilent = false);
    await pass(1100);
    expect(await Promise.all(asked.map(outcome))).toEqual(["NearestDc", "NearestDc"]);
    expect(server.seen("MsgsStateReq")[0].request.msgIds).toHaveLength(1);
});

test("a program that was blocked for ten seconds gives up its connection if the server is silent", async () => {
    const { server, session } = await running(ONLINE);
    await pass(4500);
    server.isSilent = true;
    void session.send(question()).catch(() => {});
    await pass(100);
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => clock() + 10_000);
    await pass(3000);
    expect(server.dialed.length).toBeGreaterThan(1);
});
