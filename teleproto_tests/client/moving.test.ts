import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { Telegram, after, countNewKeys, fileBytes, filePart, question, refusal } from "../network/dc/telegram";

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const never = () => new Promise<undefined>(() => {});
const isQuestionAtDc2 = (request: unknown, place: string) => request instanceof Api.help.GetNearestDc && place === "dc2";

test("requests that run while the account moves go on at its new data center", async () => {
    let asked = 0;
    const telegram = new Telegram((request, place) => {
        if (!isQuestionAtDc2(request, place)) return undefined;
        return ++asked < 3 ? refusal(303, "USER_MIGRATE_4") : never();
    });
    const client = await telegram.connected();
    const ask = () => client.invoke(question());
    const running = [ask(), ask(), ask(), ask()];
    await vi.advanceTimersByTimeAsync(5);
    const answers = await after(1000, Promise.all([...running, ask()]));
    expect(answers.map(({ thisDc }) => thisDc)).toEqual([4, 4, 4, 4, 4]);
    expect([telegram.dialed, client.session.dcId]).toEqual([["dc2", "dc4"], 4]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a request that moves with the account goes out once at its new data center, though a new session begins there", async () => {
    const telegram: Telegram = new Telegram((request, place) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        if (place === "dc2") return refusal(303, "USER_MIGRATE_4");
        const server = telegram.at(place);
        server.push(new Api.NewSessionCreated({ firstMsgId: server.requests.at(-1)!.msgId, uniqueId: bigInt(1), serverSalt: bigInt(0) }).getBytes());
        return undefined;
    });
    const client = await telegram.connected();
    for (const place of ["dc2", "dc4"]) telegram.at(place).delayMs = 10;
    expect((await after(1000, client.invoke(question()))).thisDc).toBe(4);
    expect(telegram.askedSince(/NearestDc/)).toEqual(["help.GetNearestDc at dc2", "help.GetNearestDc at dc4"]);
    await client.destroy();
});

test("a move does not ask for the settings again, but takes a waiting question along", async () => {
    let isSilent = false;
    const telegram = new Telegram((request) => (request instanceof Api.help.GetConfig && isSilent ? never() : undefined));
    const client = await telegram.connected();
    await after(100, client._switchDC(4));
    expect([telegram.askedSince(/Config/), telegram.dialed]).toEqual([[], ["dc2", "dc4"]]);
    isSilent = true;
    const reloading = client._reloadConfig();
    await vi.advanceTimersByTimeAsync(100);
    isSilent = false;
    await after(2000, Promise.all([client._switchDC(2), reloading]));
    expect(telegram.askedSince(/Config/)).toEqual(["help.GetConfig at dc4", "help.GetConfig at dc2"]);
    await client.destroy();
});

test("sessions for files stay open while the account moves", async () => {
    let send!: () => void;
    const telegram = new Telegram((request) => (request instanceof Api.upload.GetFile ? new Promise((resolve) => (send = () => resolve(fileBytes()))) : undefined));
    const client = await telegram.connected();
    const loading = client._files.run("download", 2, filePart);
    await vi.advanceTimersByTimeAsync(100);
    await after(100, client._switchDC(4));
    send();
    expect([(await after(100, loading)).className, telegram.dialed]).toEqual(["upload.File", ["dc2", "dc2 media", "dc4"]]);
    await client.destroy();
});

test("the main session takes over what the data center was asked before it became home", async () => {
    let asked = 0;
    const telegram = new Telegram((request) => (request instanceof Api.help.GetNearestDc && ++asked === 1 ? never() : undefined));
    const client = await telegram.connected();
    const answer = client.invoke(question(), 4);
    await vi.advanceTimersByTimeAsync(100);
    await after(1000, client._switchDC(4));
    expect([(await answer).thisDc, asked, telegram.dialed]).toEqual([4, 2, ["dc2", "dc4", "dc4"]]);
    expect(client._network.getSession(4).state).toBe("idle");
    await client.destroy();
});

test("a move that is asked for again while it runs is not started anew", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    telegram.accept = () => new Promise((resolve) => setTimeout(resolve, 100));
    const first = client._switchDC(4);
    await vi.advanceTimersByTimeAsync(50);
    expect(await after(1000, Promise.all([first, client._switchDC(4)]))).toEqual([true, true]);
    expect(telegram.dialed).toEqual(["dc2", "dc4"]);
    await client.destroy();
});

test("a client stopped while the account moves refuses what was asked", async () => {
    const telegram = new Telegram((request, place) => (isQuestionAtDc2(request, place) ? refusal(303, "USER_MIGRATE_4") : undefined));
    const client = await telegram.connected();
    telegram.accept = never;
    const asked = Promise.all([1, 2].map(() => client.invoke(question()).catch(({ message }) => message)));
    await vi.advanceTimersByTimeAsync(10);
    await client.disconnect();
    for (const message of await after(1000, asked)) expect(message).toMatch(/cancelled|Disconnected|while disconnected/);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a stopped client goes where a program has moved its session", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    await client.disconnect();
    client.session.setDC(4, "10.0.0.4", 443);
    await after(1000, client.connect());
    expect([(await after(100, client.invoke(question()))).thisDc, client._sender!.dcId, telegram.dialed]).toEqual([4, 4, ["dc2", "dc4"]]);
    await client.destroy();
});

test("a client stopped before it knows the new address does not connect there", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    vi.spyOn(client, "getDC").mockImplementation(async () => {
        await client.disconnect();
        return { id: 4, ipAddress: "10.0.0.4", port: 443 };
    });
    await expect(client._switchDC(4)).rejects.toThrow("Connection attempt cancelled");
    expect(telegram.dialed).toEqual(["dc2"]);
    await client.destroy();
});

test("a client stopped just before a move does not connect again", async () => {
    const telegram = new Telegram((request) => {
        if (request instanceof Api.help.GetNearestDc) return refusal(303, "PHONE_MIGRATE_4");
        return request instanceof Api.updates.GetState ? never() : undefined;
    });
    const client = await telegram.connected();
    const asked = client.invoke(question()).catch(({ message }) => message);
    await vi.advanceTimersByTimeAsync(10);
    await client.disconnect();
    expect(await after(1000, asked)).toContain("while disconnected");
    expect([telegram.dialed, client.session.dcId]).toEqual([["dc2"], 2]);
    await client.destroy();
});

test("a move does not wait for settings that the data center before it owes", async () => {
    const telegram = new Telegram((request, place) => (request instanceof Api.help.GetConfig && place === "dc2" ? never() : undefined));
    const client = telegram.client();
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(10);
    telegram.accept = (place) => {
        if (place !== "dc4") throw new Error("refused");
    };
    telegram.at("dc2").drop();
    await vi.advanceTimersByTimeAsync(10);
    vi.spyOn(client, "getDC").mockResolvedValue({ id: 4, ipAddress: "10.0.0.4", port: 443 });
    expect(await after(1000, client._switchDC(4))).toBe(true);
    expect([await connecting, client.session.dcId, (await after(100, client.invoke(question()))).thisDc]).toEqual([true, 4, 4]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});

test("a move stopped before it knows the new address leaves the next connection alone", async () => {
    const client = await new Telegram().connected();
    let find!: () => void;
    vi.spyOn(client, "getDC").mockReturnValueOnce(new Promise((resolve) => (find = () => resolve({ id: 4, ipAddress: "10.0.0.4", port: 443 }))));
    const moving = expect(client._switchDC(4)).rejects.toThrow("Connection attempt cancelled");
    await client.disconnect();
    const connecting = client.connect();
    find();
    await moving;
    await after(100, connecting);
    expect([client.connected, client.session.dcId]).toEqual([true, 2]);
    await client.destroy();
});

test("a move that cannot be saved is made all the same", async () => {
    const client = await new Telegram().connected();
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    vi.spyOn(client.session, "save").mockImplementationOnce((async () => {
        throw new Error("EROFS");
    }) as never);
    expect(await after(100, client._switchDC(4))).toBe(true);
    expect([client.session.dcId, warn.mock.calls.flat()]).toEqual([4, ["Failed to save the move to dc 4: Error: EROFS"]]);
    await client.destroy();
});
