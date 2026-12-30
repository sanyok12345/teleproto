import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { getInputUser, parseUsername } from "../../teleproto/Utils";
import { MemorySession } from "../../teleproto/sessions";

test.each([
    ["durov", ["durov", "@Durov", "t.me/durov", "https://t.me/durov/", "https://t.me/@durov", "https://t.me/s/durov", "t.me/s/durov/", "https://durov.t.me", "durov.t.me/", "tg://resolve?domain=durov"], false],
    ["AbCd_12-x", ["https://t.me/+AbCd_12-x", "t.me/+AbCd_12-x", "https://t.me/joinchat/AbCd_12-x", "tg://join?invite=AbCd_12-x", "https://t.me/+AbCd_12-x/", "t.me/joinchat/AbCd_12-x/"], true],
    [undefined, ["https://t.me/+79990001122", "https://t.me/+79990001122/", "t.me/+", "https://t.me/durov/5", "https://example.com/durov", "a.b.t.me", ""], false],
])("reads %s from every form of a link", (username, forms, isInvite) => {
    for (const form of forms) expect([form, parseUsername(form)]).toEqual([form, { username, isInvite }]);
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
