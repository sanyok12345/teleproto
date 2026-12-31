import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { downloadDcId, uploadDcId } from "../../../../teleproto/network";
import type { KeyExchange } from "../../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import { knownKey } from "../../fakeServer";
import { Telegram, after, countNewKeys, filePart, question, refusal } from "../telegram";

let newKeys: ReturnType<typeof countNewKeys>;

beforeEach(() => {
    vi.useFakeTimers();
    newKeys = countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const never = () => new Promise<undefined>(() => {});
const isQuestion = (request: unknown) => request instanceof Api.help.GetNearestDc;

function clock() {
    const startedAt = performance.now();
    return () => Math.round((performance.now() - startedAt) / 100) / 10;
}

test("the first request opens the session, brings the login, and all others share both", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const answers = await after(100, Promise.all([1, 2, 3].map(() => client.invoke(question(), 4))));
    expect(answers.map(({ thisDc }) => thisDc)).toEqual([4, 4, 4]);
    const asked = ["auth.ExportAuthorization at dc2", "auth.ImportAuthorization at dc4", ...Array(3).fill("help.GetNearestDc at dc4")];
    expect(telegram.askedSince(/auth|NearestDc/)).toEqual(asked);
    expect(telegram.dialed).toEqual(["dc2", "dc4"]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("sessions go where a program sends them with a getDC() of its own, also after a cut", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected({ downloadPool: { sessions: 1 } });
    vi.spyOn(client, "getDC").mockImplementation(async (id, isMedia) => ({ id, ipAddress: isMedia ? `files of ${id}` : `relay to ${id}`, port: 443 }));
    await after(100, client.invoke(question(), 4));
    await after(100, client._files.run("download", 2, filePart));
    await after(100, client._files.run("upload", 4, question));
    expect(telegram.dialed.splice(0)).toEqual(["dc2", "relay to 4", "files of 2", "relay to 4"]);
    telegram.at("files of 2").drop();
    await after(1000, client._files.run("download", 2, filePart));
    expect(telegram.dialed.splice(0)).toEqual(["files of 2"]);
    const sender = client._makeSender(4, () => {});
    await after(100, client._connectSender(sender, 4));
    expect(telegram.dialed).toEqual(["relay to 4"]);
    await sender.disconnect();
    await client.destroy();
});

test("a request cancelled before the login is there is never sent and leaves no load", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const controller = new AbortController();
    const cancelled = client.invoke(question(), 4, { abortSignal: controller.signal }).catch((error) => error.message);
    controller.abort(new Error("enough"));
    expect(await after(1000, cancelled)).toBe("enough");
    expect([telegram.askedSince(/help/), client._network.getSession(4).load]).toEqual([[], 0]);
    await client.destroy();
});

test("thousands of requests leave nothing behind in the slot that carried them", async () => {
    const client = await new Telegram().connected();
    const slot = client._network.getSession(4);
    for (let round = 0; round < 5; round++) {
        const answers = await after(1000, Promise.all(Array.from({ length: 1000 }, () => client.invoke(question(), 4))));
        expect(answers).toHaveLength(1000);
    }
    expect([slot.load, getEventListeners(slot["life"].signal, "abort").length, slot.sender["parts"].book.size]).toEqual([0, 0, 0]);
    await client.destroy();
});

test("a session for files ends with its next ping after five idle minutes and opens again when it is needed", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const slot = client._network.getSession(downloadDcId(2, 0));
    await after(1000, slot.ensureConnected());
    await vi.advanceTimersByTimeAsync(280_000);
    expect(slot.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(90_000);
    expect([slot.state, telegram.dialed.length]).toEqual(["idle", 2]);
    await after(1000, slot.ensureConnected());
    expect([slot.state, telegram.dialed.length]).toEqual(["ready", 3]);
    await client.destroy();
});

test.each([
    [{ idleTimeoutMs: 1000 }, 1000],
    [{ idleTimeoutMs: 0 }, Infinity],
])("the program says when idle sessions end: %j", async (downloadPool, afterMs) => {
    const client = await new Telegram().connected({ downloadPool });
    const slot = client._network.getSession(downloadDcId(2, 0));
    await after(0, slot.ensureConnected());
    await vi.advanceTimersByTimeAsync(990);
    expect(slot.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(afterMs === Infinity ? 1_000_000 : 20);
    expect(slot.state).toBe(afterMs === Infinity ? "ready" : "idle");
    await client.destroy();
});

test("ten seconds after its last request a session of a stopped client ends", async () => {
    const client = await new Telegram().connected();
    await client.disconnect();
    expect((await after(100, client.invoke(question(), 2))).thisDc).toBe(2);
    await expect(client.invoke(question())).rejects.toThrow("while disconnected");
    const slot = client._network.getSession(2);
    await vi.advanceTimersByTimeAsync(9800);
    expect(slot.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(300);
    expect([slot.state, vi.getTimerCount()]).toEqual(["idle", 0]);
    await client.destroy();
});

test("a session opens again within the limits of attempts, or after the pause a program asks for, and others do not wait for it", async () => {
    for (const [sessionStartupDelayMs, reopenedAt] of [[undefined, 1], [3000, 3]] as const) {
        const telegram = new Telegram();
        const client = await telegram.connected({ downloadPool: { sessionStartupDelayMs } });
        const seconds = clock();
        const dials: number[] = [];
        telegram.accept = () => void dials.push(seconds());
        const [first] = [0, 1].map((index) => client._network.getSession(downloadDcId(2, index)));
        client._network.getSession(downloadDcId(2, 1)).ensureConnected().catch(() => {});
        await after(100, first.ensureConnected());
        await first.sender.disconnect();
        await after(5000, Promise.all([first.ensureConnected(), first.ensureConnected()]));
        expect(dials).toEqual([0, 0, reopenedAt]);
        await client.destroy();
    }
});

test("every session has its own pauses and avoids a dead address", async () => {
    const telegram = new Telegram();
    telegram.accept = (place) => {
        if (place === "dc2 media") throw new Error("ECONNREFUSED");
    };
    const client = await telegram.connected();
    const sessions = Promise.all([0, 1, 2].map((index) => client._network.getSession(downloadDcId(2, index)).ensureConnected()));
    await vi.advanceTimersByTimeAsync(0);
    expect(telegram.dialed.slice(1)).toEqual(Array(3).fill("dc2 media"));
    telegram.accept = () => {};
    await vi.advanceTimersByTimeAsync(1100);
    expect((await sessions).every((session) => session.isConnected())).toBe(true);
    await client.destroy();
});

test("the limit of attempts belongs to the place: a session in place of another keeps it, a stopped client forgets it", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const seconds = clock();
    const dials: number[] = [];
    telegram.accept = () => void dials.push(seconds());
    const id = downloadDcId(2, 0);
    const reopen = async (times: number) => {
        while (dials.length < times) {
            await client._network.getSession(id).ensureConnected();
            client._network.removeSession(id);
        }
    };
    await after(30_000, reopen(5));
    expect(dials).toEqual([0, 1, 4, 8, 9]);
    await client.disconnect();
    await after(0, reopen(6));
    expect(dials[5]).toBe(30);
    await client.destroy();
});

test("files are asked for at the media address, also with temporary keys, uploads at the ordinary one", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected({ pfs: true });
    telegram.accept = never;
    for (const id of [downloadDcId(2, 0), uploadDcId(2, 0)]) client._network.getSession(id).ensureConnected().catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(telegram.dialed.slice(1)).toEqual(["dc2 media", "dc2"]);
    await client.destroy();
});

test("temporary keys are made for what a session does: downloads for the media servers, all else for the data center itself", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected({ pfs: true });
    const keysAt = async (id: number) => {
        newKeys.mockClear();
        client._network.getSession(id).ensureConnected().catch(() => {});
        await vi.advanceTimersByTimeAsync(100);
        return newKeys.mock.contexts.map((exchange) => {
            const { dc, expiresIn } = (exchange as KeyExchange)["params"]!;
            return `${dc} ${expiresIn ? "temporary" : "permanent"}`;
        });
    };
    expect(await keysAt(4)).toEqual(["4 permanent"]);
    expect([await keysAt(downloadDcId(4, 0)), await keysAt(uploadDcId(4, 0))]).toEqual([["-4 temporary"], ["4 temporary"]]);
    expect([await keysAt(downloadDcId(2, 0)), await keysAt(203)]).toEqual([["-2 temporary"], ["203 temporary"]]);
    await client.destroy();
});

test("a content server learns nothing about the client, and an update from it costs the connection", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    expect((await after(100, client.invoke(question(), 203))).thisDc).toBe(203);
    expect(telegram.askedSince(/auth/)).toEqual([]);
    telegram.at("dc203").push(new Api.UpdatesTooLong().getBytes());
    expect((await after(5000, client.invoke(question(), 203))).thisDc).toBe(203);
    expect(new Set(telegram.dialed.slice(2))).toEqual(new Set(["dc203"]));
    await client.destroy();
});

test("all sessions of a client may start anew at once, and no request is lost", async () => {
    const isLost = new Set<string>();
    const telegram = new Telegram((request, place) => (isQuestion(request) && !isLost.has(place) ? (isLost.add(place), never()) : undefined));
    const client = await telegram.connected();
    const idle = client._network.getSession(downloadDcId(2, 0));
    await after(100, idle.ensureConnected());
    const answers = Promise.all([undefined, 4].map((dcId) => client.invoke(question(), dcId)));
    await vi.advanceTimersByTimeAsync(100);
    const sessions = [client._sender!, client._network.getSession(4).sender];
    const ids = () => sessions.map((session) => session["parts"].state.id);
    const before = ids();
    client._restartSessions();
    expect((await after(5000, answers)).map(({ thisDc }) => thisDc)).toEqual([2, 4]);
    expect([ids().some((id, index) => id === before[index]), idle.state, client._network.getSession(4).sender === sessions[1]]).toEqual([false, "idle", true]);
    await client.destroy();
});

test("the main session takes over what a session at home was asked while the client was stopped, over one session at a time", async () => {
    let asked = 0;
    const telegram = new Telegram((request) => (isQuestion(request) && ++asked === 1 ? never() : undefined));
    const client = await telegram.connected();
    await client.disconnect();
    const late = client.invoke(question(), 2);
    await vi.advanceTimersByTimeAsync(100);
    const slot = client._network.getSession(2);
    let wasOpenBesideMain = false;
    telegram.accept = () => void (wasOpenBesideMain ||= slot.sender.isConnected());
    await after(1000, client.connect());
    expect([(await late).thisDc, telegram.dialed.length, wasOpenBesideMain, client._network.getSession(2).state]).toEqual([2, 3, false, "idle"]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a request with the number of the home data center waits for the first connect() and needs no session of its own", async () => {
    const telegram = new Telegram();
    const client = telegram.client();
    const early = client.invoke(question(), 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(telegram.dialed).toEqual([]);
    await after(100, client.connect());
    expect([(await early).thisDc, telegram.dialed]).toEqual([2, ["dc2"]]);
    await client.destroy();
});

test("a data center that does not exist is refused, and no login is asked for", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    await expect(after(100, client.invoke(question(), 9))).rejects.toThrow("Cannot find the DC with the ID of 9");
    expect(telegram.askedSince(/auth/)).toEqual([]);
    await client.destroy();
});

test("a session that was removed is replaced by the next request, one that ended by itself opens again", async () => {
    const client = await new Telegram().connected();
    const id = downloadDcId(2, 0);
    const first = client._network.getSession(id);
    await after(100, first.ensureConnected());
    await first.markDead("disconnected");
    const second = client._network.getSession(id);
    await after(1100, second.ensureConnected());
    await second.sender.disconnect();
    expect([second === first, client._network.getSession(id) === second, second.state]).toEqual([false, true, "idle"]);
    await client.destroy();
    expect(() => client._network.getSession(id)).toThrow("Network is closed");
});

test("a lost login costs the key of the data center, all sessions there end, and every request is answered", async () => {
    let isLost = false;
    const telegram = new Telegram((request, place) => {
        if (place !== "dc4" || !isLost || !(request instanceof Api.help.GetNearestDc)) return undefined;
        isLost = false;
        return refusal(401, "SESSION_REVOKED");
    });
    const client = await telegram.connected();
    const ask = async () => {
        const requests = Promise.all([1, 2, 3].map(() => client.invoke(question(), 4)));
        const file = client.invoke(filePart(), downloadDcId(4, 0));
        return [...(await after(5000, requests)).map(({ thisDc }) => thisDc), (await file).className];
    };
    expect(await ask()).toEqual([4, 4, 4, "upload.File"]);
    const slots = [4, downloadDcId(4, 0)].map((id) => client._network.getSession(id));
    telegram.asked.length = 0;
    isLost = true;
    const newKeys = countNewKeys().mockClear();
    expect(await ask()).toEqual([4, 4, 4, "upload.File"]);
    expect([telegram.askedSince(/auth/), newKeys.mock.calls.length]).toEqual([["auth.ExportAuthorization at dc2", "auth.ImportAuthorization at dc4"], 1]);
    expect([slots.map(({ state }) => state), client.session.getAuthKey(4)?.keyId]).toEqual([["dead", "dead"], knownKey().keyId]);
    await client.destroy();
});

test("a lost key that cannot be removed from the session does not stop the renewal of the login", async () => {
    let isLost = true;
    const telegram = new Telegram((request, place) => (isQuestion(request) && place === "dc4" && isLost ? ((isLost = false), refusal(401, "AUTH_KEY_UNREGISTERED")) : undefined));
    const client = await telegram.connected();
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const setAuthKey = client.session.setAuthKey.bind(client.session);
    vi.spyOn(client.session, "setAuthKey").mockImplementation((key, dcId) => {
        if (!key) throw new Error("EROFS");
        setAuthKey(key, dcId);
    });
    expect((await after(5000, client.invoke(question(), 4))).thisDc).toBe(4);
    expect([warn.mock.calls.flat(), client.session.getAuthKey(4)?.equals(knownKey())]).toEqual([["Failed to save the key of dc 4: Error: EROFS"], true]);
    await client.destroy();
});

test("a session that waits for an answer is checked at once when the account comes online", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.upload.GetFile ? never() : undefined));
    const client = await telegram.connected();
    const loading = client._files.run("download", 2, filePart).catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    const server = telegram.at("dc2 media");
    server.requests.length = 0;
    client._onlineStatus.set(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(server.names()).toEqual(["PingDelayDisconnect"]);
    await client.destroy();
    await loading;
});

test("an idle session for files does not go on dialing through an outage", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const slot = client._network.getSession(downloadDcId(2, 0));
    await after(100, slot.ensureConnected());
    telegram.accept = (place) => {
        if (place !== "dc2") throw new Error("ECONNREFUSED");
    };
    telegram.at("dc2 media").drop();
    await vi.advanceTimersByTimeAsync(400_000);
    const dials = telegram.dialed.length;
    await vi.advanceTimersByTimeAsync(400_000);
    expect([slot.state, telegram.dialed.length]).toEqual(["idle", dials]);
    await client.destroy();
});
