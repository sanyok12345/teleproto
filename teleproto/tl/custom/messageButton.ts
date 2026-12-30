import type { TelegramClient } from "../../client/TelegramClient";
import type { ButtonLike, EntityLike, MessageIDLike } from "../../define";
import type { RPCError } from "../../errors";
import { Api } from "../api";
import { Button } from "./button";
import { computeCheck } from "../../Password";

export class MessageButton {
    private readonly _client: TelegramClient;
    private readonly _chat: EntityLike;
    public readonly button: ButtonLike;
    private readonly _bot?: EntityLike;
    private readonly _msgId: MessageIDLike;

    constructor(
        client: TelegramClient,
        original: ButtonLike,
        chat: EntityLike,
        bot: EntityLike | undefined,
        msgId: MessageIDLike
    ) {
        this.button = original;
        this._bot = bot;
        this._chat = chat;
        this._msgId = msgId;
        this._client = client;
    }

    get client() {
        return this._client;
    }

    get text() {
        return !(this.button instanceof Button) ? this.button.text : "";
    }

    get data() {
        const type = this._inlineType;
        if (type instanceof Api.InlineButtonTypeCallback) {
            return type.data;
        }
    }

    get inlineQuery() {
        const type = this._inlineType;
        if (type instanceof Api.InlineButtonTypeSwitchInline) {
            return type.query;
        }
    }

    get url() {
        const type = this._inlineType;
        if (type instanceof Api.InlineButtonTypeUrl) {
            return type.url;
        }
    }

    private get _inlineType() {
        return this.button instanceof Api.KeyboardInlineButton
            ? this.button.type
            : undefined;
    }

    /**
     * Does what a tap on this button does. What comes back depends on the type of the button:
     *
     * - `InlineButtonTypeCallback`, `InlineButtonTypeGame`: the `BotCallbackAnswer`, or `null` if the bot does not answer
     *   in time. Pass your 2FA `password` if the bot asks for it.
     * - `InlineButtonTypeSwitchInline`: the updates of the `StartBot` request.
     * - `InlineButtonTypeUrl`: the URL of the button.
     * - `ButtonTypeDefault`: the message that was sent with the text of the button.
     * - `ButtonTypeRequestPhone`: the message that was sent with your contact. For your privacy this needs `sharePhone`:
     *   `true` for your own number, a string for another one, or an {@link Api.InputMediaContact}.
     * - `ButtonTypeRequestGeoLocation`: the message that was sent with the location in `shareGeo`: `[longitude, latitude]`
     *   or an {@link Api.InputMediaGeoPoint}. Telegram seems to notice locations that change too fast.
     *
     * Other buttons do nothing.
     */
    async click({
        sharePhone = false,
        shareGeo,
        password,
    }: {
        sharePhone?: boolean | string | Api.InputMediaContact;
        shareGeo?: [number, number] | Api.InputMediaGeoPoint;
        password?: string;
    }) {
        const { button } = this;
        if (button instanceof Api.KeyboardInlineButton) return this.clickInline(button.type, password);
        if (button instanceof Api.KeyboardButton) return this.clickPlain(button, sharePhone, shareGeo);
    }

    private async clickInline(type: Api.TypeInlineButtonType, password?: string) {
        const { _client: client, _chat: peer, _msgId: msgId } = this;
        if (type instanceof Api.InlineButtonTypeCallback) {
            const proof = password == undefined ? undefined : await computeCheck(await client.invoke(new Api.account.GetPassword()), password);
            return this.askBot(new Api.messages.GetBotCallbackAnswer({ peer, msgId, data: type.data, password: proof }));
        }
        if (type instanceof Api.InlineButtonTypeGame) {
            return this.askBot(new Api.messages.GetBotCallbackAnswer({ peer, msgId, game: true }));
        }
        if (type instanceof Api.InlineButtonTypeSwitchInline) {
            return client.invoke(new Api.messages.StartBot({ bot: this._bot, peer, startParam: type.query }));
        }
        if (type instanceof Api.InlineButtonTypeUrl) return type.url;
    }

    private async clickPlain(
        { type, text }: Api.KeyboardButton,
        sharePhone: boolean | string | Api.InputMediaContact,
        shareGeo?: [number, number] | Api.InputMediaGeoPoint
    ) {
        if (type instanceof Api.ButtonTypeDefault) return this._client.sendMessage(this._chat, { message: text, parseMode: undefined });
        if (type instanceof Api.ButtonTypeRequestPhone) return this.sendContact(sharePhone);
        if (type instanceof Api.ButtonTypeRequestGeoLocation) return this._client.sendFile(this._chat, { file: locationOf(shareGeo) });
    }

    private async askBot(request: Api.messages.GetBotCallbackAnswer) {
        try {
            return await this._client.invoke(request);
        } catch (error) {
            if ((error as RPCError).errorMessage === "BOT_RESPONSE_TIMEOUT") return null;
            throw error;
        }
    }

    private async sendContact(sharePhone: boolean | string | Api.InputMediaContact) {
        if (!sharePhone) throw new Error("cannot click on phone buttons unless sharePhone=true");
        const isOwn = sharePhone == true;
        if (!isOwn && typeof sharePhone !== "string") return this._client.sendFile(this._chat, { file: sharePhone });
        const me = await this._client.getMe();
        const contact = new Api.InputMediaContact({
            phoneNumber: (isOwn ? me.phone : sharePhone) || "",
            firstName: me.firstName || "",
            lastName: me.lastName || "",
            vcard: "",
        });
        return this._client.sendFile(this._chat, { file: contact });
    }
}

function locationOf(geo?: [number, number] | Api.InputMediaGeoPoint): Api.InputMediaGeoPoint {
    if (!geo) throw new Error("cannot click on geo buttons unless shareGeo=[longitude, latitude]");
    if (!Array.isArray(geo)) return geo;
    return new Api.InputMediaGeoPoint({ geoPoint: new Api.InputGeoPoint({ long: geo[0], lat: geo[1] }) });
}
