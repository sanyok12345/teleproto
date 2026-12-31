import type { TelegramClient } from "../../TelegramClient";
import type { Entity } from "../../../define";
import { EventCommon } from "../../../events/common";
import { getPeer } from "../../../Utils";
import bigInt = require("big-integer");

/** Chat access for raw updates; entity fetching is deferred until `getChat()`. */
export class UpdateContext extends EventCommon {
    private pendingChat?: Promise<Entity | undefined>;

    constructor(client: TelegramClient, peerId?: string, entities?: Map<string, Entity>) {
        super({ chatPeer: peerId === undefined ? undefined : getPeer(bigInt(peerId)) });
        this._entities = entities ?? new Map();
        this._setClient(client);
    }

    /** Attached users and chats keyed by marked peer ID; reading never makes an RPC. */
    get peers(): ReadonlyMap<string, Entity> {
        return this._entities;
    }

    /** Returns the attached chat or fetches it, sharing concurrent calls within this update. */
    async getChat(): Promise<Entity | undefined> {
        if (!this.pendingChat) {
            this.pendingChat = super.getChat();
        }
        const pending = this.pendingChat;
        try {
            return await pending;
        } finally {
            if (this.pendingChat === pending) this.pendingChat = undefined;
        }
    }
}

/** The original event with non-enumerable `context` and `missed`. */
export type WithUpdateContext<T> = T & {
    readonly context: UpdateContext;
    /** `true` when the update was not delivered live and was fetched later, after a gap, a reconnect or a restart. */
    readonly missed: boolean;
};
