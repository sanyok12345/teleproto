import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TelegramClient } from "../../teleproto";
import { Telegram, after, countNewKeys, question } from "../network/dc/telegram";

type Ask = (request: { className: string }, ...rest: unknown[]) => Promise<unknown>;

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function putBefore(client: TelegramClient, door: (className: string) => void | Promise<unknown>) {
    const doors = client as unknown as Record<"invoke" | "invokeWithSender", Ask>;
    for (const name of ["invoke", "invokeWithSender"] as const) {
        const real = doors[name].bind(client);
        doors[name] = async (request, ...rest) => {
            await door(request.className);
            return real(request, ...rest);
        };
    }
}

test("a client connects although its program holds back every request until then", async () => {
    const client = new Telegram().client();
    const connecting: Promise<unknown> = client.connect();
    putBefore(client, () => connecting);
    expect(await after(1000, connecting)).toBe(true);
    expect((await after(1000, client.invoke(question(), 4))).thisDc).toBe(4);
    await client.destroy();
});

test("a program that lets only known requests through does not meet those the client needs for itself", async () => {
    const ways: [(client: TelegramClient) => Promise<unknown>, string[]][] = [
        [(client) => client.invoke(question(), 4), ["help.GetNearestDc", "auth.ExportAuthorization"]],
        [(client) => client._connectSender(client._makeSender(4, () => {}), 4), ["auth.ExportAuthorization"]],
    ];
    for (const [goElsewhere, expected] of ways) {
        const client = new Telegram().client();
        const seen: string[] = [];
        putBefore(client, (className) => void seen.push(className));
        await after(1000, client.connect());
        await after(1000, goElsewhere(client));
        expect(seen).toEqual(["updates.GetState", ...expected]);
        await client.destroy();
    }
});

test("the first questions of a new client leave without passing through the program", async () => {
    const telegram = new Telegram();
    const client = telegram.client();
    client.session.setAuthKey(undefined, 2);
    const seen: string[] = [];
    putBefore(client, (className) => void seen.push(className));
    await after(1000, client.connect());
    expect([telegram.asked, seen]).toEqual([["help.GetNearestDc at dc2", "help.GetConfig at dc2", "help.GetAppConfig at dc2"], []]);
    await client.destroy();
});
