import { EventBuilder, EventCommon } from "./common";
import type { TelegramClient } from "../client/TelegramClient";
import { Api } from "../tl";

export interface RawInterface {
    /**
     * The classes that are handled, for example `[Api.UpdateNewMessage]`; all of them by default.
     */
    types?: Function[];
    func?: CallableFunction;
}

/**
 * The raw updates that Telegram sends. These are {@link Api.TypeUpdate} objects.
 * They are useful for everything that has no event of its own.
 * @example
 * ```ts
 * client.addEventHandler((update) => {
 *   console.log("Received new Update");
 *   console.log(update);
 * });
 * ```
 */
export class Raw extends EventBuilder {
    private readonly types?: Function[];

    constructor(params: RawInterface) {
        super({ func: params.func });
        this.types = params.types;
    }

    async resolve(client: TelegramClient) {
        this.resolved = true;
    }

    build(update: Api.TypeUpdate): Api.TypeUpdate {
        return update;
    }

    filter(event: EventCommon) {
        if (this.types && !this.types.some((type) => event instanceof type)) return;
        return super.filter(event);
    }
}
