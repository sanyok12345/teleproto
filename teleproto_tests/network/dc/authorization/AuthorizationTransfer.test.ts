import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { downloadDcId, uploadDcId } from "../../../../teleproto/network";
import { knownKey } from "../../fakeServer";
import { Telegram, after, countNewKeys, filePart, question, refusal, signedIn } from "../telegram";

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const isImport = (request: unknown) => request instanceof Api.auth.ImportAuthorization;
const isExport = (request: unknown) => request instanceof Api.auth.ExportAuthorization;
const exported = "auth.ExportAuthorization at dc2";
const imported = "auth.ImportAuthorization at dc4";

test("files of another data center wait until the session for requests has brought the login", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const load = () => client._files.run("download", 4, filePart);
    const files = await after(1000, Promise.all([load(), load(), load()]));
    expect(files.map(({ className }) => className)).toEqual(Array(3).fill("upload.File"));
    expect(telegram.askedSince(/auth|upload/)).toEqual([exported, imported, ...Array(3).fill("upload.GetFile at dc4 media")]);
    expect(telegram.dialed).toEqual(["dc2", "dc4", "dc4 media", "dc4 media"]);
    await client.destroy();
});

test.each([
    [1, 5, 2, "answered"],
    [9, 5, 5, "AUTH_BYTES_INVALID"],
    [9, 2, 2, "AUTH_BYTES_INVALID"],
])("a login refused %i times is exported again, %i times at most", async (refusals, requestRetries, exports, result) => {
    let left = refusals;
    const telegram = new Telegram((request) => (isImport(request) && left-- > 0 ? refusal(400, "AUTH_BYTES_INVALID") : undefined));
    const client = await telegram.connected({ requestRetries });
    const slot = client._network.getSession(uploadDcId(4, 0));
    const asked = slot.ensureConnected().then(() => "answered", (error) => error.errorMessage);
    expect(await after(2000, asked)).toBe(result);
    expect(telegram.askedSince(/Export/)).toEqual(Array(exports).fill(exported));
    await client.destroy();
});

test("a busy data center gets the login a little later", async () => {
    let isBusy = true;
    const telegram = new Telegram((request) => (isImport(request) && isBusy ? ((isBusy = false), refusal(500, "INTERNAL")) : undefined));
    const client = await telegram.connected();
    expect((await after(5000, client.invoke(question(), 4))).thisDc).toBe(4);
    expect(telegram.askedSince(/auth/)).toEqual([exported, imported, imported]);
    await client.destroy();
});

test("a data center that Telegram calls invalid is asked without a login, and the login is not asked for again and again", async () => {
    const telegram = new Telegram((request) => (isExport(request) ? refusal(400, "DC_ID_INVALID") : undefined));
    const client = await telegram.connected();
    const exports = [];
    for (let round = 0; round < 3; round++) {
        expect((await after(1000, client.invoke(question(), 4))).thisDc).toBe(4);
        exports.push(telegram.askedSince(/auth/).length);
    }
    expect([exports, client.session.getAuthKey(4)]).toEqual([[1, 1, 0], undefined]);
    await client.destroy();
});

test("the key of another data center is stored only together with the login", async () => {
    let signIn!: () => void;
    const telegram = new Telegram((request) => (isImport(request) ? new Promise((resolve) => (signIn = () => resolve(signedIn()))) : undefined));
    const client = await telegram.connected();
    const asked = client.invoke(question(), 4);
    await vi.advanceTimersByTimeAsync(1000);
    expect([client._dcenters.get(4).authKey.equals(knownKey()), client.session.getAuthKey(4)]).toEqual([true, undefined]);
    signIn();
    await after(100, asked);
    expect(client.session.getAuthKey(4)?.equals(knownKey())).toBe(true);
    await client.destroy();
});

test("a session that cannot store a key does not hold up the login", async () => {
    const client = await new Telegram().connected();
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    vi.spyOn(client.session, "setAuthKey").mockImplementation(() => {
        throw new Error("EROFS");
    });
    expect((await after(100, client.invoke(question(), 4))).thisDc).toBe(4);
    expect(warn.mock.calls.flat()).toEqual(["Failed to save the key of dc 4: Error: EROFS"]);
    await client.destroy();
});

test("a new account becomes known at every data center that was used before its sign-in", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.auth.CheckPassword ? signedIn() : undefined));
    const client = await telegram.connected();
    await after(1000, client.invoke(question(), 4));
    await after(1000, client._switchDC(4));
    telegram.asked.length = 0;
    await after(1000, client.invoke(new Api.auth.CheckPassword({ password: new Api.InputCheckPasswordEmpty() })));
    expect(telegram.askedSince(/auth/)).toEqual(["auth.CheckPassword at dc4", "auth.ExportAuthorization at dc4", "auth.ImportAuthorization at dc2"]);
    expect([4, 2].map((dcId) => client._dcenters.get(dcId).authorized)).toEqual([true, true]);
    await client.destroy();
});

test("only the main session makes the key of the home data center, files wait for it", async () => {
    const telegram = new Telegram();
    const client = telegram.client();
    client.session.setAuthKey(undefined, 2);
    const newKeys = countNewKeys().mockClear();
    const file = client._files.run("download", 2, filePart);
    await vi.advanceTimersByTimeAsync(1000);
    expect([telegram.dialed, newKeys.mock.calls.length]).toEqual([[], 0]);
    await after(1000, client.connect());
    expect([(await file).className, telegram.dialed.length, newKeys.mock.calls.length]).toEqual(["upload.File", 2, 1]);
    await client.destroy();
});

test("sessions for files at home end with the key, and nobody makes another one for them", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const slot = client._network.getSession(downloadDcId(2, 0));
    await after(100, slot.ensureConnected());
    const newKeys = countNewKeys().mockClear();
    await client._dcenters.get(2).authKey.setKey(undefined);
    await client._authKeyCallback(undefined, 2);
    expect([slot.state, client.session.getAuthKey(2)]).toEqual(["dead", undefined]);
    await expect(client._network.getSession(downloadDcId(2, 0)).ensureConnected()).rejects.toMatchObject({ errorMessage: "AUTH_KEY_UNREGISTERED" });
    expect(newKeys).not.toHaveBeenCalled();
    await client.destroy();
});

test("a sender that a program made itself gets the login of the account and finds its data center", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const sender = client._makeSender(4, () => {});
    expect(await after(1000, client._connectSender(sender, 4))).toBe(sender);
    expect((await after(100, client.invokeWithSender(question(), sender))).thisDc).toBe(4);
    expect(telegram.askedSince(/auth|Nearest/)).toEqual([exported, imported, "help.GetNearestDc at dc4"]);
    const stopped = client._makeSender(4, () => {});
    await stopped.disconnect();
    await expect(client._connectSender(stopped, 4)).rejects.toThrow("Connection attempt cancelled");
    await expect(client._connectSender(client._makeSender(9, () => {}), 9)).rejects.toThrow("Cannot find the DC with the ID of 9");
    expect(telegram.dialed).toEqual(["dc2", "dc4"]);
    await sender.disconnect();
    await client.destroy();
});
