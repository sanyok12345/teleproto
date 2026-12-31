import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { knownKey } from "../network/fakeServer";
import { Telegram, after, countNewKeys, ownUser, question, refusal } from "../network/dc/telegram";
import { rememberSelf } from "../../teleproto/client/rememberSelf";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function signedInAt(telegram: Telegram, ...dcIds: number[]) {
    const session = new MemorySession();
    for (const dcId of dcIds) session.setAuthKey(knownKey(), dcId);
    return telegram.connected({}, session);
}

test.each([
    [new Api.auth.LoggedOut({}), true],
    [refusal(400, "NOPE"), false],
])("logging out makes every data center forget its key, over connections of its own: %#", async (answer, result) => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? answer : undefined));
    const client = await signedInAt(telegram, 4);
    const warn = vi.spyOn(client._log, "warn");
    telegram.dialed.length = 0;
    expect(await after(1000, client.logOut())).toBe(result);
    expect(telegram.askedSince(/LogOut|Destroy/).sort()).toEqual(["DestroyAuthKey at dc2", "DestroyAuthKey at dc4", "auth.LogOut at dc2"]);
    const sessions = telegram.at("dc2").requests.filter(({ name }) => /LogOut|Destroy/.test(name)).map(({ session }) => session);
    expect([telegram.dialed.sort(), new Set(sessions).size]).toEqual([["dc2", "dc4"], 2]);
    expect([client.session.getAuthKey(4), client.session.dcId, warn.mock.calls.length]).toEqual([undefined, 0, result ? 0 : 1]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("the data centers are told to forget their keys where the program has reached them", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined));
    const session = new MemorySession();
    session.setAuthKey(knownKey(), 4);
    const client = telegram.client({}, session);
    client.session.setDC(2, "relay to 2", 443);
    vi.spyOn(client, "getDC").mockImplementation(async (id) => ({ id, ipAddress: `relay to ${id}`, port: 443 }));
    await after(100, client.connect());
    expect(await after(1000, client.logOut())).toBe(true);
    expect(telegram.askedSince(/Destroy/).sort()).toEqual(["DestroyAuthKey at relay to 2", "DestroyAuthKey at relay to 4"]);
    await client.destroy();
});

test("a data center that cannot be reached holds up logging out for ten seconds at most", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined));
    const client = await signedInAt(telegram, 4);
    const warn = vi.spyOn(client._log, "warn");
    telegram.accept = (place) => (place === "dc4" ? new Promise<void>(() => {}) : undefined);
    let isDone = false;
    const leaving = client.logOut().then(() => (isDone = true));
    await vi.advanceTimersByTimeAsync(9900);
    expect(isDone).toBe(false);
    await after(200, leaving);
    expect(warn.mock.calls.flat()).toEqual(["Error: dc 4 did not confirm that it has forgotten its key"]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a client that is destroyed waits for no data center to forget its key", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined));
    const client = await signedInAt(telegram, 4);
    const warn = vi.spyOn(client._log, "warn");
    telegram.accept = (place) => (place === "dc4" ? new Promise<void>(() => {}) : undefined);
    const leaving = client.logOut();
    await vi.advanceTimersByTimeAsync(1000);
    await after(0, client.destroy());
    expect([await after(0, leaving), telegram.at("dc4").open, vi.getTimerCount(), warn.mock.calls]).toEqual([true, 0, 0, []]);
});

test("a client may connect again while a data center still holds up the log out", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined));
    const client = await signedInAt(telegram, 4);
    telegram.accept = (place) => (place === "dc4" ? new Promise<void>(() => {}) : undefined);
    const leaving = client.logOut();
    await vi.advanceTimersByTimeAsync(1000);
    expect([client.session.dcId, client.session.getAuthKey(4)]).toEqual([0, undefined]);
    countNewKeys();
    await after(100, client.connect());
    await after(10_000, leaving);
    expect([client.connected, (await after(100, client.invoke(question()))).thisDc]).toEqual([true, 2]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a key that the server has forgotten already is no trouble", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined));
    const client = await signedInAt(telegram, 4);
    const warn = vi.spyOn(client._log, "warn");
    telegram.at("dc4").refusal = Buffer.from("6cfeffff", "hex");
    expect(await after(1000, client.logOut())).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    await client.destroy();
});

test("the next account finds nothing of the one before", async () => {
    let asked = 0;
    const telegram = new Telegram((request) => {
        if (request instanceof Api.auth.LogOut) return new Api.auth.LoggedOut({});
        return request instanceof Api.help.GetNearestDc && ++asked === 1 ? refusal(420, "FLOOD_WAIT_5") : undefined;
    });
    const client = await signedInAt(telegram);
    client._onlineStatus.set(true);
    rememberSelf(client, ownUser({ premium: true, bot: true }));
    const waiting = client.invoke(question()).catch((error) => error.message);
    await vi.advanceTimersByTimeAsync(1000);
    await after(1000, client.logOut());
    expect([client._bot, client._premium, client._selfInputPeer, client._appConfig, client._sender]).toEqual(Array(5).fill(undefined));
    expect(client._isOnline()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect([await waiting, asked]).toEqual([expect.stringContaining("disconnected"), 1]);
    await client.destroy();
});
