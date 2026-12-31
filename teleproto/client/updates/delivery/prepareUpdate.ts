import type { Entity } from "../../../define";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { peerIdOf } from "./peerIdOf";
import { expandShortMessage } from "./shortMessages";
import { UpdateContext } from "./UpdateContext";
import type { AnyUpdate } from "./updateNames";

interface AttachedFields {
    message?: unknown;
    missed?: boolean;
    _entities?: Map<string, Entity>;
}

export function attachContext(client: TelegramClient, event: object, update: AnyUpdate): void {
    if ("context" in event) return;
    const attached = update as AttachedFields;
    if (!("missed" in event)) Object.defineProperty(event, "missed", { value: attached.missed === true, configurable: true });
    let context: UpdateContext | undefined;
    Object.defineProperty(event, "context", {
        get: () => (context ??= new UpdateContext(client, peerIdOf(update), attached._entities)),
    });
}

export function prepareUpdate(client: TelegramClient, received: AnyUpdate): AnyUpdate {
    const { _entities } = received as AttachedFields;
    const expanded = expandShortMessage(received, client._selfInputPeer?.userId);
    const update = expanded ? Object.assign(expanded, { _entities }) : received;
    const { message } = update as AttachedFields;
    const isMessage = message instanceof Api.Message || message instanceof Api.MessageService;
    if (isMessage && message._client !== client) message._finishInit(client, _entities ?? new Map());
    if (!("state" in update)) Object.defineProperty(update, "state", { value: {}, writable: true });
    attachContext(client, update, update);
    return update;
}
