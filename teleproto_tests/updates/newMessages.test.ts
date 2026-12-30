import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { EditedMessage, NewMessage, Raw } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);
const steps = { pts: 1, ptsCount: 1 };
const message = (fields: object = {}) => new Api.Message({ id: 1, peerId: new Api.PeerUser({ userId: id(7) }), date: 1, message: "", ...fields });

async function passes(params: ConstructorParameters<typeof NewMessage>[0], fields: object) {
    const builder = new NewMessage(params);
    await builder.resolve(new TelegramClient(new MemorySession(), 1, "hash", {}));
    return !!builder.filter(builder.build(new Api.UpdateNewMessage({ message: message(fields), ...steps }), undefined, id(1))!);
}

test.each<[ConstructorParameters<typeof NewMessage>[0], boolean[]]>([
    [{}, [true, true]],
    [{ incoming: true }, [true, false]],
    [{ incoming: false }, [false, true]],
    [{ outgoing: true }, [false, true]],
    [{ incoming: true, outgoing: true }, [true, true]],
])("new messages with %o", async (params, expected) => {
    expect([await passes(params, {}), await passes(params, { out: true })]).toEqual(expected);
});

test("neither incoming nor outgoing messages is a mistake", () => {
    expect(() => new NewMessage({ incoming: false, outgoing: false })).toThrow("neither incoming nor outgoing");
});

test("an error handler that fails while a message is prepared is logged", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const logged = vi.spyOn(client._log, "error").mockImplementation(() => {});
    client._errorHandler = async () => Promise.reject(new Error("no space"));
    const broken = Object.assign(message(), { _finishInit: () => { throw new Error("broken"); } });
    new NewMessage({}).build(new Api.UpdateNewMessage({ message: broken, ...steps }), undefined, id(1))!._setClient(client);
    await vi.waitFor(() => expect(logged).toHaveBeenLastCalledWith("Error in update error handler: Error: no space"));
});

test("new messages are chosen by sender, forward and text", async () => {
    const fwdFrom = new Api.MessageFwdHeader({ date: 1 });
    expect([await passes({ fromUsers: [7] }, {}), await passes({ fromUsers: [8] }, {})]).toEqual([true, false]);
    expect([await passes({ forwards: true }, { fwdFrom }), await passes({ forwards: false }, { fwdFrom })]).toEqual([true, false]);
    expect([await passes({ pattern: /^\/start/ }, { message: "/start" }), await passes({ pattern: /^\/start/ }, { message: "hi" })]).toEqual([true, false]);
});

test("edited messages and raw updates are chosen by their class", () => {
    const edit = new Api.UpdateEditMessage({ message: message(), ...steps });
    const created = new Api.UpdateNewMessage({ message: message(), ...steps });
    expect([edit, created].map((update) => !!new EditedMessage({}).build(update, undefined, id(1)))).toEqual([true, false]);
    const raw = Object.assign(new Raw({ types: [Api.UpdateNewMessage] }), { resolved: true });
    expect([edit, created].map((update) => !!raw.filter(update as any))).toEqual([false, true]);
});
