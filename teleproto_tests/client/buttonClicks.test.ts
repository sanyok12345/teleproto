import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { MessageButton } from "../../teleproto/tl/custom/messageButton";

const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
const me = new Api.User({ id: bigInt(1), self: true, firstName: "Me", phone: "555" });
const contact = new Api.InputMediaContact({ phoneNumber: "1", firstName: "Ann", lastName: "", vcard: "" });
const data = Buffer.from("yes");
const inline = (type: Api.TypeInlineButtonType) => new Api.KeyboardInlineButton({ text: "Go", type });
const plain = (type: Api.TypeButtonType) => new Api.KeyboardButton({ text: "Go", type });
const phone = plain(new Api.ButtonTypeRequestPhone());
const location = plain(new Api.ButtonTypeRequestGeoLocation());

function clickable(button: Api.TypeKeyboardButton | Api.TypeKeyboardInlineButton, answer: () => unknown = () => "answer") {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sent: unknown[] = [];
    const send = async (what: unknown) => (sent.push(what), answer()) as any;
    vi.spyOn(client, "getMe").mockResolvedValue(me as any);
    vi.spyOn(client, "invoke").mockImplementation(send);
    vi.spyOn(client, "sendMessage").mockImplementation((_, params) => send(params));
    vi.spyOn(client, "sendFile").mockImplementation((_, params) => send(params));
    return { sent, click: (how = {}) => new MessageButton(client, button, chat, "bot", 7).click(how) };
}

test.each<[string, Parameters<typeof clickable>[0], object, object]>([
    ["a callback button", inline(new Api.InlineButtonTypeCallback({ data })), {}, { className: "messages.GetBotCallbackAnswer", peer: chat, msgId: 7, data }],
    ["a game button", inline(new Api.InlineButtonTypeGame()), {}, { className: "messages.GetBotCallbackAnswer", peer: chat, msgId: 7, game: true }],
    ["an inline mode button", inline(new Api.InlineButtonTypeSwitchInline({ query: "cats" })), {}, { className: "messages.StartBot", bot: "bot", peer: chat, startParam: "cats" }],
    ["a text button", plain(new Api.ButtonTypeDefault()), {}, { message: "Go" }],
    ["a phone button with the own number", phone, { sharePhone: true }, { file: { phoneNumber: "555", firstName: "Me", lastName: "" } }],
    ["a phone button with another number", phone, { sharePhone: "777" }, { file: { phoneNumber: "777", firstName: "Me", lastName: "" } }],
    ["a phone button with a contact", phone, { sharePhone: contact }, { file: contact }],
    ["a location button", location, { shareGeo: [1.5, 2.5] }, { file: { geoPoint: { long: 1.5, lat: 2.5 } } }],
])("a click on %s", async (_, button, how, expected) => {
    const { click, sent } = clickable(button);
    expect(await click(how)).toBe("answer");
    expect(sent).toMatchObject([expected]);
});

test("a link button returns its link, an unknown button nothing", async () => {
    const link = clickable(inline(new Api.InlineButtonTypeUrl({ url: "https://t.me" })));
    const poll = clickable(plain(new Api.ButtonTypeRequestPoll({})));
    expect([await link.click(), await poll.click(), link.sent, poll.sent]).toEqual(["https://t.me", undefined, [], []]);
});

test("a number or location is never shared unasked", async () => {
    const buttons = [clickable(phone), clickable(location)];
    await expect(buttons[0].click()).rejects.toThrow("cannot click on phone buttons unless sharePhone=true");
    await expect(buttons[1].click()).rejects.toThrow("cannot click on geo buttons unless shareGeo=[longitude, latitude]");
    expect(buttons.flatMap(({ sent }) => sent)).toEqual([]);
});

test("only the silence of a bot is no error", async () => {
    const failing = (errorMessage: string) => () => {
        throw Object.assign(new Error(errorMessage), { errorMessage });
    };
    const button = inline(new Api.InlineButtonTypeCallback({ data }));
    expect(await clickable(button, failing("BOT_RESPONSE_TIMEOUT")).click()).toBeNull();
    await expect(clickable(button, failing("DATA_INVALID")).click()).rejects.toThrow("DATA_INVALID");
});
