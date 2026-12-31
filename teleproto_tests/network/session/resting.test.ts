import { expect, test, vi } from "vitest";
import { Api } from "../../../teleproto";
import { rpcResult } from "../fakeServer";
import { nearest, openSession, pass, question, refuse, stopTheClock } from "../openSession";

stopTheClock();

const MINUTE = 60_000;

async function resting(afterMs: number, isExact: boolean) {
    const onConnectionBreak = vi.fn();
    const opened = await openSession({ isMainSender: false, purpose: "download", rest: () => ({ afterMs, isExact }), onConnectionBreak });
    await pass(10);
    return { ...opened, onConnectionBreak };
}

test("a session for files ends with its next ping after nobody has used it for five minutes", async () => {
    const { session, told, onConnectionBreak } = await resting(5 * MINUTE, false);
    await pass(4 * MINUTE);
    void session.send(question());
    await pass(5 * MINUTE - 1000);
    expect(session.isConnected()).toBe(true);
    await pass(66_000);
    expect([session.lifecycle, onConnectionBreak.mock.calls]).toEqual(["dead", [[2, "disconnected"]]]);
    expect(told).toEqual(["connecting", "connect", "state 1"]);
});

test("a time that the program gave ends the session at that moment", async () => {
    const { session } = await resting(7000, true);
    await pass(6950);
    expect(session.isConnected()).toBe(true);
    await pass(60);
    expect(session.lifecycle).toBe("dead");
});

test("a session that is connected again after its rest has the whole time again", async () => {
    const { server, session } = await resting(7000, true);
    await pass(60_000);
    void session.connect(server.connection());
    await pass(6900);
    expect(session.isConnected()).toBe(true);
    await pass(200);
    expect(session.lifecycle).toBe("dead");
});

test("every answer and every update counts as use", async () => {
    const { server, session } = await resting(7000, true);
    server.answer = () => undefined;
    void session.send(question());
    await pass(5000);
    server.push(rpcResult(server.seen("help.GetNearestDc")[0].msgId, nearest().getBytes()));
    await pass(6000);
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(6900);
    expect(session.isConnected()).toBe(true);
    await pass(200);
    expect(session.lifecycle).toBe("dead");
});

test("a session does not rest while a request is on its way", async () => {
    const { server, session } = await resting(7000, true);
    server.answer = () => new Promise(() => {});
    void session.send(question()).catch(() => {});
    await pass(30_000);
    expect(session.lifecycle).not.toBe("dead");
});

test("a session that nobody uses does not go on dialing during an outage", async () => {
    const { server, session, onConnectionBreak } = await resting(5 * MINUTE, false);
    server.accept = refuse;
    server.drop();
    await pass(4 * MINUTE);
    expect(session.lifecycle).toBe("reconnecting");
    await pass(80_000);
    expect([session.lifecycle, onConnectionBreak.mock.calls]).toEqual(["dead", [[2, "disconnected"]]]);
});
