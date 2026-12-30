import type { FieldDef } from "./schema";

export type TlUtils = {
    getInputPeer: (value: unknown) => unknown;
    getInputChannel: (value: unknown) => unknown;
    getInputUser: (value: unknown) => unknown;
    getInputMedia: (value: unknown) => unknown;
    getInputPhoto: (value: unknown) => unknown;
    getInputMessage: (value: unknown) => unknown;
    getInputDocument: (value: unknown) => unknown;
    getInputChatPhoto: (value: unknown) => unknown;
};

export type TlClient = {
    getInputEntity: (value: unknown) => Promise<unknown>;
    _getInputDialog: (value: unknown) => Promise<unknown>;
    _getInputNotify: (value: unknown) => Promise<unknown>;
    getPeerId: (value: unknown, addMark: boolean) => Promise<unknown>;
};

const NAMED_CASTS = new Set(["chatId,long"]);
const TYPE_CASTS = new Set([
    "InputPeer",
    "InputChannel",
    "InputUser",
    "InputDialogPeer",
    "InputNotifyPeer",
    "InputMedia",
    "InputPhoto",
    "InputMessage",
    "InputDocument",
    "InputChatPhoto",
]);

export function inputCastOf(field: FieldDef): string | undefined {
    const named = `${field.name},${field.type}`;
    if (NAMED_CASTS.has(named)) return named;
    return TYPE_CASTS.has(field.type ?? "") ? (field.type as string) : undefined;
}

export async function castInput(utils: TlUtils, client: TlClient, value: unknown, cast: string): Promise<unknown> {
    switch (cast) {
        case "InputPeer":
            return utils.getInputPeer(await client.getInputEntity(value));
        case "InputChannel":
            return utils.getInputChannel(await client.getInputEntity(value));
        case "InputUser":
            return utils.getInputUser(await client.getInputEntity(value));
        case "InputDialogPeer":
            return client._getInputDialog(value);
        case "InputNotifyPeer":
            return client._getInputNotify(value);
        case "InputMedia":
            return utils.getInputMedia(value);
        case "InputPhoto":
            return utils.getInputPhoto(value);
        case "InputMessage":
            return utils.getInputMessage(value);
        case "InputDocument":
            return utils.getInputDocument(value);
        case "InputChatPhoto":
            return utils.getInputChatPhoto(value);
        case "chatId,long":
            return client.getPeerId(value, false);
        default:
            throw new Error("unsupported peer type : " + cast);
    }
}

interface Resolvable {
    resolve(client: TlClient, utils: TlUtils, seen: Set<unknown>): Promise<void>;
}

interface ResolveContext {
    client: TlClient;
    utils: TlUtils;
    seen: Set<unknown>;
}

function isResolvable(value: unknown): value is Resolvable {
    return !!value && typeof value === "object" && typeof (value as Partial<Resolvable>).resolve === "function";
}

export async function resolveFields(
    context: { isTlType(type: string): boolean },
    fields: readonly FieldDef[],
    object: Record<string, unknown> & { _coerceArgs(): void },
    { client, utils, seen }: ResolveContext
): Promise<void> {
    if (seen.has(object)) return;
    seen.add(object);
    object._coerceArgs();
    const resolved = async (value: unknown, cast?: string): Promise<unknown> => {
        if (isResolvable(value)) await value.resolve(client, utils, seen);
        return cast ? castInput(utils, client, value, cast) : value;
    };
    for (const field of fields) {
        const value = object[field.name];
        if (value === undefined || value === null) continue;
        const cast = inputCastOf(field);
        if (!cast && field.type !== "X" && !context.isTlType(field.type ?? "")) continue;
        if (field.isVector && Array.isArray(value)) {
            const items: unknown[] = [];
            for (const item of value) items.push(await resolved(item, cast));
            object[field.name] = items;
        } else {
            object[field.name] = await resolved(value, cast);
        }
    }
}
