import { expect, test, vi } from "vitest";
import { Api } from "../../../teleproto";
import { UpdateConnectionState, type MTProtoSession } from "../../../teleproto/network";
import { RpcAnswers } from "../../../teleproto/network/mtproto/incoming/RpcAnswers";
import { transportError, type FakeServer } from "../fakeServer";
import { openSession, outcome, pass, question, refuse, stopTheClock } from "../openSession";

stopTheClock();

type OnCall = (index: number, session: MTProtoSession, server: FakeServer) => void;

/** A connection, an update, a lost line and a refused key: everything a session has to tell. */
async function life(onCall: OnCall = () => {}) {
    const calls: string[] = [];
    let opened: Awaited<ReturnType<typeof openSession>> | undefined;
    let isInside = false;
    const call = (name: string) => {
        calls.push(isInside ? `${name} inside another one` : name);
        if (!opened) return;
        isInside = true;
        try {
            onCall(calls.length - 1, opened.session, opened.server);
        } finally {
            isInside = false;
        }
    };
    const _errorHandler = async () => call("error");
    opened = await openSession(
        {
            client: { _errorHandler } as never,
            lifecycleCallback: call,
            updateCallback: (_client, update) => call(update instanceof UpdateConnectionState ? `state ${update.state}` : "update"),
            autoReconnectCallback: () => call("returned"),
            authKeyCallback: (key) => call(key ? "key" : "no key"),
            onTemporaryKey: () => call("temporary key"),
        },
        { makesKeys: true }
    );
    const { session, server } = opened;
    const asked = [session.send(question())];
    await pass(20);
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(20);
    server.drop();
    await pass(1500);
    server.keys.delete([...server.keys.keys()][0]);
    server.drop(transportError(-404));
    asked.push(session.send(question()));
    for (const request of asked) request.catch(() => {});
    await pass(5000);
    return { ...opened, calls, asked };
}

test("the program hears of everything in order", async () => {
    const { session, calls } = await life();
    await session.disconnect();
    expect(calls).toEqual([
        ...["connecting", "connect", "state 1", "update"],
        ...["disconnect", "state -1", "reconnecting", "connect", "state 1", "returned"],
        ...["disconnect", "state -1", "reconnecting", "temporary key", "connect", "state 1", "returned"],
        ...["disconnect", "state -1"],
    ]);
});

test("callbacks that throw change nothing", async () => {
    const calm = await life();
    await calm.session.disconnect();
    const wild = await life(() => {
        throw new Error("a fault of the program");
    });
    expect(await Promise.all(wild.asked.map(outcome))).toEqual(["NearestDc", "NearestDc"]);
    await wild.session.disconnect();
    expect(wild.calls.filter((name) => name !== "error")).toEqual(calm.calls);
});

test("a program may stop the session inside any of its callbacks", async () => {
    const { session, calls } = await life();
    await session.disconnect();
    for (let at = 1; at < calls.length - 2; at++) {
        const stopped = await life((index, inside) => void (index === at && inside.disconnect()));
        const pair = { connect: ["state 1"], disconnect: ["state -1"] }[calls[at]] ?? [];
        expect(stopped.calls.slice(at + 1), `${calls[at]} (${at})`).toEqual([...pair, "disconnect", "state -1"]);
        expect([stopped.session.lifecycle, (await Promise.all(stopped.asked.map(outcome))).includes("waits")]).toEqual(["dead", false]);
    }
});

test("a program may stop the session and connect anew inside any of its callbacks", async () => {
    const { session, calls } = await life();
    await session.disconnect();
    for (let at = 1; at < calls.length - 2; at++) {
        let connecting: Promise<unknown> | undefined;
        const again = await life((index, inside, server) => {
            if (index !== at) return;
            void inside.disconnect();
            connecting = inside.connect(server.connection());
        });
        const answer = again.session.send(question());
        await pass(12_000);
        const where = `${calls[at]} (${at})`;
        expect([await outcome(connecting!), await outcome(answer), again.session.lifecycle, again.server.open], where).toEqual(["true", "NearestDc", "connected", 1]);
        await again.session.disconnect();
    }
});

test("a program may connect again and ask at once when it hears that its session has ended", async () => {
    let asked: Promise<unknown> | undefined;
    const events: string[] = [];
    const { session, server } = await openSession({
        lifecycleCallback: (event) => {
            events.push(event);
            if (event !== "disconnect" || asked) return;
            void session.connect(server.connection());
            asked = session.send(question());
        },
    });
    await pass(10);
    await session.disconnect();
    expect(session.lifecycle).toBe("connecting");
    await pass(1100);
    expect([await outcome(asked!), session.lifecycle, events]).toEqual(["NearestDc", "connected", ["connecting", "connect", "disconnect", "connecting", "connect"]]);
});

test("a session that ends by itself has ended when the program hears of it", async () => {
    const seen: string[] = [];
    const onConnectionBreak = vi.fn((dcId: number, reason?: string) => void seen.push(`${dcId} ${reason} ${session.lifecycle}`));
    const { session, server } = await openSession({ isMainSender: false, autoReconnect: false, onConnectionBreak });
    await pass(10);
    const waiting = session.send(question());
    server.drop();
    await pass(10);
    expect([seen, await outcome(waiting)]).toEqual([["2 disconnected dead"], "Error: Connection to dc 2 was lost"]);
});

test("a session has a connection from the moment the program hears of it until it hears of the end", async () => {
    const seen: [string, boolean][] = [];
    const running: { session?: MTProtoSession } = {};
    const { server, session } = await openSession({ lifecycleCallback: (event) => void seen.push([event, !!running.session?.connection]) });
    running.session = session;
    await pass(10);
    server.drop();
    await pass(1100);
    expect(seen).toEqual([["connecting", false], ["connect", true], ["disconnect", false], ["reconnecting", false], ["connect", true]]);
});

test("the program hears of a fault inside the session, and the connection goes on", async () => {
    const _errorHandler = vi.fn();
    const { server, session } = await openSession({ client: { _errorHandler } as never });
    await pass(10);
    vi.spyOn(RpcAnswers.prototype, "handle").mockImplementationOnce(() => refuse());
    session.send(question()).catch(() => {});
    await pass(10);
    const asked = session.send(question());
    await pass(10);
    expect([_errorHandler.mock.calls.map(([{ message }]) => message), await outcome(asked), server.dialed.length]).toEqual([["ECONNREFUSED"], "NearestDc", 1]);
});

test.each([
    ["returns nothing", () => {}],
    ["throws", () => refuse()],
])("an error handler that %s silences no other callback", async (_what, end) => {
    const errors: string[] = [];
    const _errorHandler = (error: Error) => {
        errors.push(error.message);
        end();
    };
    const lifecycleCallback = (event: string) => {
        throw new Error(event);
    };
    const { session, server, told } = await openSession({ client: { _errorHandler } as never, lifecycleCallback });
    await pass(10);
    server.drop();
    await pass(2000);
    expect([session.lifecycle, told]).toEqual(["connected", ["state 1", "state -1", "state 1"]]);
    expect(errors).toEqual(["connecting", "connect", "disconnect", "reconnecting", "connect"]);
});
