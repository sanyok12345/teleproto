import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { StoreSession, StringSession, type MemorySession } from "../../teleproto/sessions";

const KEY = Buffer.alloc(256, 7);
const SAVED_KEY = JSON.stringify(KEY);
const IPV4 = "1AgAOMTQ5LjE1NC4xNjcuNTEBu" + "wcHB".repeat(85) + "wc=";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "stored-formats-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

const folder = () => join(home, "bot");
const fileOf = (key: string) => join(folder(), encodeURIComponent(`${folder()}:${key}`));
const loginOf = (session: MemorySession) => [session.dcId, session.serverAddress, session.port, session.authKey?.getKey()?.equals(KEY)];

function writeFolder(files: Record<string, string>) {
    mkdirSync(folder());
    for (const [key, value] of Object.entries(files)) writeFileSync(fileOf(key), value);
}

async function signedIn<S extends MemorySession>(session: S, address = "149.154.167.51"): Promise<S> {
    const key = new AuthKey();
    await key.setKey(KEY);
    session.setDC(2, address, 443);
    session.setAuthKey(key);
    return session;
}

test("the text of a login is the same in every version", async () => {
    const session = await signedIn(new StringSession(""));
    expect(session.save()).toBe(IPV4);
    for (const address of ["149.154.167.51", "2001:67c:4e8:f002::a", "venus.web.telegram.org"]) {
        const text = (await signedIn(new StringSession(""), address)).save();
        const restored = new StringSession(text);
        await restored.load();
        expect([loginOf(restored), restored.save()]).toEqual([[2, address, 443, true], text]);
    }
});

test("a login text with a bare IP address is read", async () => {
    const ipv6 = Buffer.from("2001067c04e8f002000000000000000a", "hex");
    for (const [ip, address] of [[Buffer.from([149, 154, 167, 51]), "149.154.167.51"], [ipv6, "2001:67c:4e8:f002::a"]] as const) {
        const text = Buffer.concat([Buffer.from([2]), ip, Buffer.from([1, 187]), KEY]).toString("base64");
        const session = new StringSession("1" + text.replaceAll("+", "-").replaceAll("/", "_"));
        await session.load();
        expect(loginOf(session)).toEqual([2, address, 443, true]);
    }
});

test("a folder of an earlier version keeps the login and everybody known", async () => {
    writeFolder({
        dcId: "2",
        port: "443",
        serverAddress: '"149.154.167.51"',
        authKey: SAVED_KEY,
        "777": '["777","-1234567890123456789","durov","79991112233","Paul","1798660003955"]',
        "-1001500000001": '["-1001500000001","9",null,null,"News","1798660003951"]',
        "-4242": '["-4242","0",null,null,"Family","1798660003951"]',
    });
    const session = new StoreSession(folder());
    await session.load();
    expect(loginOf(session)).toEqual([2, "149.154.167.51", 443, true]);
    const person = new Api.InputPeerUser({ userId: bigInt(777), accessHash: bigInt("-1234567890123456789") });
    for (const key of [777, "777", "durov", "@Durov", "+79991112233", "Paul"]) expect(session.getInputEntity(key)).toEqual(person);
    const news = new Api.InputPeerChannel({ channelId: bigInt(1500000001), accessHash: bigInt(9) });
    for (const key of ["-1001500000001", "News"]) expect(session.getInputEntity(key)).toEqual(news);
    expect(session.getInputEntity(-4242)).toEqual(new Api.InputPeerChat({ chatId: bigInt(4242) }));
});

test("a folder is written as earlier versions expect it", async () => {
    const session = await signedIn(new StoreSession(folder()));
    session.setUpdateState({ pts: 1, qts: 2, date: 3, seq: 4, channels: { 5: 6 } });
    session.processEntities([new Api.User({ id: bigInt(777), accessHash: bigInt(-9), username: "Durov", phone: "7999", firstName: "Paul" })]);
    const files = Object.fromEntries(readdirSync(folder()).map((name) => [decodeURIComponent(name).slice(folder().length + 1), readFileSync(join(folder(), name), "utf8")]));
    expect(files).toEqual({
        dcId: "2",
        port: "443",
        serverAddress: '"149.154.167.51"',
        authKey: SAVED_KEY,
        dcAuthKeys: "{}",
        updateState: '{"pts":1,"qts":2,"date":3,"seq":4,"channels":{"5":6}}',
        "777": '["777","-9","durov","7999","Paul"]',
    });
});
