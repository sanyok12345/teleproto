import { Album, type AlbumEvent } from "../../../events/Album";
import type { EventBuilder } from "../../../events/common";
import { buildEvent } from "./buildEvent";
import type { HandlerChain } from "./HandlerChain";
import type { NextFn, UpdateMiddleware } from "./middleware";
import { attachContext } from "./prepareUpdate";
import { ReadyGate } from "./ReadyGate";
import type { UpdateFilter } from "./UpdateFilter";
import { nameOf, toNames, type AnyUpdate, type UpdateName } from "./updateNames";

export function forNames(wanted: UpdateName | UpdateName[], filter: UpdateFilter, handler: UpdateMiddleware): UpdateMiddleware {
    const names = toNames(wanted);
    return async (update, next) => {
        const name = nameOf(update);
        if (!name || !names.has(name) || !(await filter.matches(update))) return next();
        await handler(update, next);
    };
}

export function forEvents(
    handlers: HandlerChain,
    builder: EventBuilder,
    filter: UpdateFilter,
    handler: UpdateMiddleware
): UpdateMiddleware {
    const { client } = handlers;
    const handle = async (event: any, update: AnyUpdate, next: NextFn) => {
        attachContext(client, event, update);
        if (!(await builder.filter(event)) || !(await filter.matches(update))) return next();
        await handler(event, next);
    };
    const handleAlbum = async (event: AlbumEvent) => {
        const [update] = event.originalUpdates;
        await handle(event, update, async () => {}).catch((error) => handlers.report(error, update));
    };
    const gate = new ReadyGate(() => builder.resolved, async () => builder.resolve(client));
    builder.client = client;
    return async (update, next) => {
        try {
            const resolved = gate.pass(update);
            if (resolved) await resolved;
        } catch (error) {
            await handlers.report(error as Error, update);
            return next();
        }
        const event = buildEvent(client, builder, update, builder instanceof Album ? handleAlbum : undefined);
        if (!event) return next();
        await handle(event, update, next);
    };
}
