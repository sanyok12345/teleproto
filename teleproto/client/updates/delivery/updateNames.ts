import { UpdateConnectionState } from "../../../network";
import type { Api } from "../../../tl";
import type { UpdateGap } from "../state/UpdateGap";
import type { WithUpdateContext } from "./UpdateContext";

const PREFIX = "Update";

type BareUpdateName<K extends string> = K extends `Update${infer Rest}` ? Uncapitalize<Rest> : never;

/** Raw updates of the current layer keyed by schema name, derived from the generated API. */
export type UpdateByName = {
    [K in Api.TypeUpdate["className"] as BareUpdateName<K>]: Extract<Api.TypeUpdate, { className: K }>;
};

/**
 * Schema constructor without the `update` prefix: `updateNewChannelMessage` is
 * `"newChannelMessage"`. Plus `"connectionState"` for connection updates and
 * `"gap"` for {@link UpdateGap}.
 */
export type UpdateName = (keyof UpdateByName & string) | "connectionState" | "gap";

/** Anything the chain can carry: a raw update, a connection update or a gap. */
export type AnyUpdate = Api.TypeUpdate | UpdateConnectionState | UpdateGap;

/** The update a handler subscribed to `Name` receives. */
export type UpdateOf<Name extends UpdateName> = WithUpdateContext<
    Name extends keyof UpdateByName ? UpdateByName[Name] : Name extends "gap" ? UpdateGap : UpdateConnectionState
>;

function uncapitalized(name: string): string {
    return name.charAt(0).toLowerCase() + name.slice(1);
}

export function toNames(names: UpdateName | UpdateName[]): Set<string> {
    return new Set([names].flat().map(uncapitalized));
}

export function nameOf(update: AnyUpdate): string | undefined {
    if (update instanceof UpdateConnectionState) return "connectionState";
    const className: string | undefined = update?.className;
    return className && uncapitalized(className.startsWith(PREFIX) ? className.slice(PREFIX.length) : className);
}
