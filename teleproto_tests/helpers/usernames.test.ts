import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { getInputUser, parseUsername } from "../../teleproto/Utils";
import { MemorySession } from "../../teleproto/sessions";

test.each([
    "https://t.me/+AbCd_-Ef12",
    "t.me/+AbCd_-Ef12/",
    "http://www.telegram.me/+AbCd_-Ef12",
    "https://t.me/joinchat/AbCd_-Ef12",
    "tg://join?invite=AbCd_-Ef12",
])("%s is an invite", (link) => {
    expect(parseUsername(link)).toEqual({ username: "AbCd_-Ef12", isInvite: true });
});

test.each([
    "Durov",
    " @durov ",
    "t.me/durov",
    "https://t.me/durov/",
    "HTTPS://T.ME/Durov",
    "https://telegram.dog/durov",
    "https://t.me/s/durov",
    "https://durov.t.me",
    "durov.t.me/",
    "tg://resolve?domain=durov",
])("%s is a user name", (text) => {
    expect(parseUsername(text)).toEqual({ username: "durov", isInvite: false });
});

test.each([
    "https://t.me/+79991234567",
    "https://t.me/+79991234567/",
    "https://t.me/+",
    "https://t.me/durov/1",
    "https://example.com/t.me/durov",
    "https://www.t.me",
    "john@example",
    "john@example.com",
    "ab",
    "",
])("%s is neither", (text) => {
    expect(parseUsername(text)).toEqual({ username: undefined, isInvite: false });
});

test("a full user stands for its user", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client.session.processEntities([new Api.User({ id: bigInt(5), accessHash: bigInt(50) })]);
    const full = new Api.UserFull({ id: bigInt(5) } as never);
    expect((await client.getInputEntity(full)) as Api.InputPeerUser).toMatchObject({ userId: bigInt(5), accessHash: bigInt(50) });
    expect(() => getInputUser(full)).toThrow("Cannot cast UserFull");
});

test("a chat is found by the invite link that Telegram gives today", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const chat = new Api.Channel({ id: bigInt(7), accessHash: bigInt(70), title: "Private", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const invoke = vi.spyOn(client, "invoke").mockResolvedValue(new Api.ChatInviteAlready({ chat }) as never);
    expect(await client.getEntity("https://t.me/+AbCd_12-x")).toBe(chat);
    expect(invoke.mock.calls[0][0]).toMatchObject({ className: "messages.CheckChatInvite", hash: "AbCd_12-x" });
});
