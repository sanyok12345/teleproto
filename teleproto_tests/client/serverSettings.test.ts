import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { rememberSelf } from "../../teleproto/client/rememberSelf";
import { Raw } from "../../teleproto/events";
import { FakeServer, clientOf, config, knownKey } from "../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Answer = ReturnType<FakeServer["answer"]>;

const refusal = (errorCode: number, errorMessage: string) => new Api.RpcError({ errorCode, errorMessage });
const user = (bot = false) => new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true, bot });
const appConfig = (hash: number, limit: number) =>
    new Api.help.AppConfig({ hash, config: new Api.JsonObject({ value: [new Api.JsonObjectValue({ key: "limit", value: new Api.JsonNumber({ value: limit }) })] }) });

function starting(answer: (request: any) => Answer = () => undefined, isNew = false) {
    const server = new FakeServer();
    const asked: [name: string, at: number][] = [];
    const startedAt = Date.now();
    server.answer = (request) => {
        if (request instanceof Api.GetFutureSalts) return undefined;
        asked.push([request.className, (Date.now() - startedAt) / 1000]);
        if (request instanceof Api.updates.GetState) return answer(request) ?? new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
        return answer(request) ?? (request instanceof Api.help.GetConfig ? config([2, 4].map((id) => ({ id, ip: `10.0.0.${id}` }))) : undefined);
    };
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    client.session.setDC(2, "10.0.0.2", 443);
    client.session.setAuthKey(knownKey(), 4);
    if (isNew) client.session.setAuthKey(undefined, 2);
    client._dcenters.get(2, knownKey());
    const names = () => asked.splice(0).flatMap(([name]) => (/^(auth|help|updates)\./.test(name) ? [name] : []));
    const timesOf = (wanted: string) => asked.flatMap(([name, at]) => (name === wanted ? [at] : []));
    return { client, server, names, timesOf };
}

async function started(...options: Parameters<typeof starting>) {
    const start = starting(...options);
    const connecting = start.client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    return start;
}

test("the first requests go out together, without waiting for each other", async () => {
    const saved = starting(() => new Promise(() => {}));
    void saved.client.connect();
    await vi.advanceTimersByTimeAsync(10);
    expect(saved.names().sort()).toEqual(["help.GetConfig", "updates.GetState"]);
    const fresh = starting((request) => (request instanceof Api.help.GetConfig ? undefined : new Promise(() => {})), true);
    const question = fresh.client.connect().then(() => fresh.client.invoke(new Api.help.GetNearestDc()));
    question.catch(() => {});
    await vi.advanceTimersByTimeAsync(10);
    expect(fresh.names()).toEqual(["help.GetNearestDc", "help.GetConfig", "help.GetAppConfig", "help.GetNearestDc"]);
    for (const { client } of [saved, fresh]) await client.destroy();
});

test("requests made while the client starts do not wait for the settings", async () => {
    const { client } = starting((request) => (request instanceof Api.help.GetNearestDc ? new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 }) : new Promise(() => {})));
    void client.connect();
    await vi.advanceTimersByTimeAsync(0);
    const asked = client.invoke(new Api.help.GetNearestDc());
    await vi.advanceTimersByTimeAsync(10);
    expect((await asked).thisDc).toBe(2);
    await client.destroy();
});

test("a busy server does not hold back the start and is asked again with growing pauses", async () => {
    for (const [refused, pauses] of [[refusal(500, "INTERNAL"), [1, 3, 7]], [refusal(420, "FLOOD_WAIT_90"), [90, 180, 270]]] as const) {
        let left = 3;
        const { client, timesOf } = await started((request) => (request instanceof Api.help.GetConfig && left-- > 0 ? refused : undefined));
        expect(client._config).toBeUndefined();
        await vi.advanceTimersByTimeAsync(300_000);
        expect(timesOf("help.GetConfig").map(Math.floor)).toEqual([0, ...pauses]);
        expect(client._config).toBeInstanceOf(Api.Config);
        await client.destroy();
    }
});

test("a start whose settings are refused ends with the refusal and can be repeated", async () => {
    let isRefused = true;
    const { client, timesOf, names } = starting((request) => (request instanceof Api.help.GetConfig && isRefused ? refusal(400, "CONNECTION_API_ID_INVALID") : undefined));
    const refused = expect(client.connect()).rejects.toMatchObject({ errorMessage: "CONNECTION_API_ID_INVALID" });
    await vi.advanceTimersByTimeAsync(30_000);
    await refused;
    expect(timesOf("updates.GetState")).toHaveLength(1);
    names();
    isRefused = false;
    const again = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    expect([await again, names(), await client.connect()]).toEqual([true, ["help.GetConfig", expect.stringMatching(/^updates\./)], false]);
    await client.destroy();
});

test("a stopped client does not go on asking a busy server", async () => {
    const { client, timesOf } = await started((request) => (request instanceof Api.help.GetConfig ? refusal(420, "FLOOD_WAIT_90") : undefined));
    await client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(80_000);
    expect([await connecting, timesOf("help.GetConfig").length]).toEqual([true, 2]);
    await client.destroy();
});

test("an update that comes while the client starts waits for the first handler", async () => {
    let answer!: (settings: Api.Config) => void;
    const { client, server } = starting((request) => (request instanceof Api.help.GetConfig ? new Promise((resolve) => (answer = resolve)) : undefined));
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    server.push(new Api.UpdateShort({ update: new Api.UpdateUserTyping({ userId: bigInt(5), action: new Api.SendMessageTypingAction() }), date: 1 }).getBytes());
    await vi.advanceTimersByTimeAsync(100);
    answer(config());
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    rememberSelf(client, user());
    const seen: string[] = [];
    client.addEventHandler(({ className }: Api.TypeUpdate) => void seen.push(className), new Raw({}));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["UpdateUserTyping"]);
    await client.destroy();
});

test("the settings are asked for once at a time, and again a minute after a refusal", async () => {
    let isRefused = false;
    const { client, timesOf, names } = await started((request) => (request instanceof Api.help.GetConfig && isRefused ? refusal(400, "METHOD_INVALID") : undefined));
    names();
    isRefused = true;
    const reloads = [client._reloadConfig(), client._reloadConfig(), client._reloadConfig()];
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all(reloads);
    isRefused = false;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(timesOf("help.GetConfig").map(Math.round)).toEqual([0, 60]);
    await client.destroy();
});

test("an account that has just signed in reads its settings, and only a user those of the app", async () => {
    for (const isBot of [false, true]) {
        let version = 0;
        const hashes: number[] = [];
        const { client, names } = await started((request) => {
            if (request instanceof Api.auth.ImportBotAuthorization) return new Api.auth.Authorization({ user: user(isBot) });
            if (!(request instanceof Api.help.GetAppConfig)) return undefined;
            hashes.push(request.hash);
            return ++version < 3 ? appConfig(7, version) : new Api.help.AppConfigNotModified();
        }, true);
        expect(names()).toContain("help.GetAppConfig");
        const signingIn = client.invoke(new Api.auth.ImportBotAuthorization({ flags: 0, apiId: 1, apiHash: "hash", botAuthToken: "1:a" }));
        await vi.advanceTimersByTimeAsync(100);
        await signingIn;
        expect(names().filter((name) => name.startsWith("help."))).toEqual(isBot ? ["help.GetConfig"] : ["help.GetConfig", "help.GetAppConfig"]);
        void client._reloadConfig();
        await vi.advanceTimersByTimeAsync(100);
        expect([hashes, client._appConfig]).toEqual(isBot ? [[0], { limit: 1 }] : [[0, 7, 7], { limit: 2 }]);
        await client.destroy();
    }
});

test("the settings of the app wait until it is known that the account is no bot", async () => {
    const answers = (request: any) => (request instanceof Api.help.GetAppConfig ? appConfig(7, 1) : undefined);
    const { client, names } = await started(answers);
    expect([names().includes("help.GetAppConfig"), await client._getAppConfig()]).toEqual([false, {}]);
    rememberSelf(client, user());
    const settings = client._getAppConfig();
    await vi.advanceTimersByTimeAsync(100);
    expect([names(), await settings]).toEqual([["help.GetAppConfig"], { limit: 1 }]);
    await client.destroy();
});

test("an unknown data center is looked up in new settings, but not more often than every twenty seconds", async () => {
    let known = [2, 4];
    const { client, timesOf } = await started((request) => (request instanceof Api.help.GetConfig ? config(known.map((id) => ({ id, ip: `10.0.0.${id}` }))) : undefined));
    await expect(client.getDC(7)).rejects.toThrow("Cannot find the DC with the ID of 7");
    known = [2, 4, 7];
    await vi.advanceTimersByTimeAsync(20_000);
    const found = Promise.all([client.getDC(7), client.getDC(8).catch((error) => error.message)]);
    await vi.advanceTimersByTimeAsync(100);
    expect([(await found)[0].ipAddress, (await found)[1], timesOf("help.GetConfig").map(Math.floor)]).toEqual(["10.0.0.7", "Cannot find the DC with the ID of 8", [0, 20]]);
    await client.destroy();
    await expect(client.getDC(8)).rejects.toThrow("Cannot find the DC with the ID of 8");
});

test("an address asked for while the client starts comes from the settings, or from the built-in list if the server is busy", async () => {
    for (const [isBusy, address] of [[false, "10.0.0.4"], [true, "149.154.167.91"]] as const) {
        const { client, server } = starting((request) => (request instanceof Api.help.GetConfig && isBusy ? refusal(500, "INTERNAL") : undefined));
        server.delayMs = 50;
        const connecting = client.connect();
        await vi.advanceTimersByTimeAsync(60);
        expect([client.connected, client._config]).toEqual([true, undefined]);
        const asked = client.getDC(4);
        await vi.advanceTimersByTimeAsync(100);
        expect((await asked).ipAddress).toBe(address);
        await connecting;
        await client.destroy();
    }
});
