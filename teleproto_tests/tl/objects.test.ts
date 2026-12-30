import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { Reader } from "../../teleproto/tl/binary/Reader";

const read = (object: { getBytes(): Buffer }) => new Reader(object.getBytes()).tgReadObject();
const user = (id: number) => new Api.PeerUser({ userId: bigInt(id) });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

test.each([0, 1, 3, 252, 253, 254, 255, 256, 70_000])("strings and bytes of %i bytes are read exactly", (length) => {
    const text = "x".repeat(length);
    const bytes = Buffer.alloc(length, 7);
    const file = new Api.InputFile({ id: bigInt(1), parts: 1, name: text, md5Checksum: "й🙂" });
    expect(read(file)).toMatchObject({ parts: 1, name: text, md5Checksum: "й🙂" });
    const part = read(new Api.upload.SaveFilePart({ fileId: bigInt(-5), filePart: 2, bytes }));
    expect(part.bytes.equals(bytes)).toBe(true);
    expect(part.fileId.toString()).toBe("-5");
    expect(part.filePart).toBe(2);
});

test("a truncated string is rejected", () => {
    const data = new Api.InputFile({ id: bigInt(1), parts: 1, name: "name", md5Checksum: "sum" }).getBytes();
    expect(() => new Reader(data.subarray(0, data.length - 4)).tgReadObject()).toThrow("No more data left to read");
});

test("built objects own their arguments and read objects derive them", () => {
    const args = { userId: bigInt(7) };
    const built = new Api.PeerUser(args);
    expect(Object.keys(built)).toEqual(["originalArgs", "userId"]);
    expect((built as any).originalArgs).toBe(args);
    const parsed = read(built);
    expect(Object.keys(parsed)).toEqual(["userId"]);
    expect(parsed.originalArgs.userId.eq(7)).toBe(true);
    expect(parsed).toBeInstanceOf(Api.PeerUser);
    expect(parsed.constructor).toBe(Api.PeerUser);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(built));
});

test("a plain object needs no tag for a type with one constructor, even if requests return that type too", () => {
    const update = (params: object) => new Api.phone.JoinGroupCall({ call: new Api.InputGroupCallInviteMessage({ msgId: 1 }), joinAs: new Api.InputPeerSelf(), params: params as Api.DataJSON });
    expect(update({ data: "{}" }).getBytes()).toEqual(update(new Api.DataJSON({ data: "{}" })).getBytes());
    expect(() => new Api.messages.GetHistory({ peer: { chatId: 5 } as never }).getBytes()).toThrow('Ambiguous type "InputPeer"');
});

test("missing random IDs are still generated", () => {
    const request = new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "hi" });
    expect(bigInt.isInstance(request.randomId)).toBe(true);
    const forward = new Api.messages.ForwardMessages({ fromPeer: new Api.InputPeerSelf(), toPeer: new Api.InputPeerSelf(), id: [1, 2] });
    expect(forward.randomId).toHaveLength(2);
});

test("read and built messages carry the same state", () => {
    const channel = new Api.PeerChannel({ channelId: bigInt(1234567890) });
    const cases: [ConstructorParameters<typeof Api.Message>[0], string | undefined][] = [
        [{ id: 1, peerId: user(7), date: 1, message: "in" }, "7"],
        [{ id: 2, peerId: user(7), date: 1, message: "out", out: true }, undefined],
        [{ id: 3, peerId: channel, fromId: user(8), date: 1, message: "group" }, "8"],
        [{ id: 4, peerId: channel, date: 1, message: "post", post: true }, "-1001234567890"],
        [{ id: 5, peerId: channel, date: 1, message: "anonymous" }, undefined],
    ];
    for (const [args, sender] of cases) {
        const built = new Api.Message(args);
        for (const message of [built, read(built)]) {
            expect(message.senderId?.toString()).toBe(sender);
            expect(message.chatId?.toString()).toBe(args.peerId === channel ? "-1001234567890" : "7");
            expect(message.message).toBe(args.message);
            expect("action" in message).toBe(true);
        }
    }
    expect(() => new Api.Message({ id: 0, peerId: user(7), date: 1, message: "" })).toThrow("id is a required attribute");
});

test("objects work the same where code generation is forbidden", async () => {
    vi.resetModules();
    vi.stubGlobal("Function", class {
        constructor() {
            throw new EvalError("Code generation from strings disallowed");
        }
    });
    const { Api: Strict } = await import("../../teleproto/tl");
    const { Reader: StrictReader } = await import("../../teleproto/tl/binary/Reader");
    expect(Strict).not.toBe(Api);
    const args = { id: 5, peerId: new Strict.PeerUser({ userId: bigInt(7) }), date: 1, message: "hi" };
    const built = new Strict.Message(args);
    const parsed = new StrictReader(built.getBytes()).tgReadObject();
    expect((built as any).originalArgs).toBe(args);
    expect(parsed.senderId.toString()).toBe("7");
    expect(parsed.message).toBe("hi");
    expect(parsed.getBytes()).toEqual(built.getBytes());
    expect(Object.keys(new Strict.PeerUser({ userId: bigInt(7) }))).toEqual(["originalArgs", "userId"]);
});
