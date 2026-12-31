import type { EntityLike } from "../../../define";
import { _intoIdSet } from "../../../events/common";
import { isArrayLike } from "../../../Helpers";
import type { HandlerChain } from "./HandlerChain";
import { peerIdOf } from "./peerIdOf";
import { ReadyGate } from "./ReadyGate";
import type { WithUpdateContext } from "./UpdateContext";
import type { AnyUpdate } from "./updateNames";

export interface FilterOptions {
    chats?: EntityLike | EntityLike[];
    blacklistChats?: boolean;
    func?: (update: WithUpdateContext<AnyUpdate>) => unknown;
}

export class UpdateFilter {
    private readonly ids = new Set<string>();
    private readonly gate = new ReadyGate(() => !this.unresolved.length, (update) => this.resolveChats(update));
    private unresolved: EntityLike[] = [];

    constructor(
        private readonly handlers: HandlerChain,
        private readonly options: FilterOptions
    ) {
        const { chats } = options;
        if (chats !== undefined) this.unresolved = isArrayLike<EntityLike>(chats) ? chats : [chats];
    }

    async matches(update: AnyUpdate): Promise<boolean> {
        const { options } = this;
        const resolved = this.gate.pass(update);
        if (resolved) await resolved;
        if (options.chats !== undefined && !this.isFromWantedChat(update)) return false;
        return !options.func || !!(await options.func(update as WithUpdateContext<AnyUpdate>));
    }

    private isFromWantedChat(update: AnyUpdate): boolean {
        const { blacklistChats } = this.options;
        if (blacklistChats && this.unresolved.length) return false;
        const peerId = peerIdOf(update);
        const isListed = peerId !== undefined && this.ids.has(peerId);
        return blacklistChats ? !isListed : isListed;
    }

    private async resolveChats(update: AnyUpdate): Promise<void> {
        const failed: EntityLike[] = [];
        for (const chat of this.unresolved) {
            try {
                for (const id of (await _intoIdSet(this.handlers.client, chat)) ?? []) this.ids.add(id);
            } catch (error) {
                failed.push(chat);
                await this.handlers.report(error as Error, update);
            }
        }
        this.unresolved = failed;
    }
}
