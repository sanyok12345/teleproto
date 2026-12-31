import type { TelegramClient } from "../../TelegramClient";
import type { EventBuilder } from "../../../events/common";
import type { Entity } from "../../../define";
import { returnBigInt } from "../../../Helpers";
import type { Api } from "../../../tl";

export function buildEvent(client: TelegramClient, builder: EventBuilder, update: unknown, callback?: CallableFunction): any {
    const self = client._selfInputPeer;
    builder.client = client;
    const event = builder.build(update as Api.TypeUpdate, callback, self && returnBigInt(self.userId));
    if (!event) return undefined;
    event._client = client;
    if ("_eventName" in event) {
        event.originalUpdate = update;
        event._entities = (update as { _entities?: Map<string, Entity> })._entities ?? new Map();
        event._setClient(client);
    }
    return event;
}
