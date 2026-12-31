import type { EntityLike } from "../../define";
import type { EventBuilder } from "../../events/common";
import { isArrayLike } from "../../Helpers";
import { UpdateConnectionState } from "../../network";
import type { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { ChannelWatch } from "./channels/ChannelWatch";
import { HandlerChain } from "./delivery/HandlerChain";
import { compose, type UpdateMiddleware } from "./delivery/middleware";
import { prepareUpdate } from "./delivery/prepareUpdate";
import { forEvents, forNames } from "./delivery/subscriptions";
import type { WithUpdateContext } from "./delivery/UpdateContext";
import { UpdateFilter } from "./delivery/UpdateFilter";
import type { AnyUpdate, UpdateName, UpdateOf } from "./delivery/updateNames";
import type { ChannelPollingState, UpdateState } from "./UpdateManager";

export type { NextFn, UpdateMiddleware } from "./delivery/middleware";
export type { AnyUpdate, UpdateByName, UpdateName, UpdateOf } from "./delivery/updateNames";

const LOST_AUTHORIZATION = new Set([
    "AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "AUTH_KEY_DUPLICATED",
    "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED", "USER_DEACTIVATED_BAN",
]);

/** Removes whatever {@link ClientUpdates.use}, {@link ClientUpdates.on} or {@link ClientUpdates.watch} registered. */
export type Unsubscribe = () => void;

/** Options of {@link ClientUpdates.watch}. */
export interface WatchOptions {
    /** Receives matching updates independently of the middleware chain. Defaults to false. */
    independent?: boolean;
    /**
     * Which updates to hand the handler - raw names or an event builder.
     * Defaults to new messages, i.e. `["newMessage", "newChannelMessage"]`.
     */
    events?: UpdateName | UpdateName[] | EventBuilder;
    /** Extra predicate; the handler runs only when it returns a truthy value. */
    func?: (update: WithUpdateContext<AnyUpdate>) => unknown | Promise<unknown>;
    /**
     * Most messages fetched with `messages.getHistory` to fill a gap of these
     * chats; overrides a smaller `channelGapBackfill`. Defaults to 0.
     */
    backfill?: number;
}

/** Filters accepted by {@link ClientUpdates.on}, mirroring the event builders. */
export interface OnOptions {
    /** Bypasses the middleware chain; `next()` only advances this registration's handler array. */
    independent?: boolean;
    /**
     * Only handle updates coming from these chats - a username, an id or an
     * entity. Updates that carry no peer at all (`updateDcOptions`,
     * `updatePrivacy` and the like) never match this filter.
     */
    chats?: EntityLike | EntityLike[];
    /** Treat `chats` as a blacklist instead of a whitelist. */
    blacklistChats?: boolean;
    /** Extra predicate; the handler runs only when it returns a truthy value. */
    func?: (update: WithUpdateContext<AnyUpdate>) => unknown | Promise<unknown>;
}

/**
 * The update pipeline of a client, reachable as `client.updates`.
 *
 * Handlers form one chain: `next()` passes the update on, returning without it
 * consumes the update. {@link on} matches first, by raw schema name or by an
 * event builder; {@link watch} also polls channel differences for the chats
 * it is given.
 * `independent: true` registrations run alongside this chain and cannot consume each other's updates.
 *
 * A raw name gives the original `Api.TypeUpdate`, a builder gives its event
 * object. Direct and small-group messages arrive as the `updateShortMessage`
 * containers, which are not part of the `Update` union; the chain expands them,
 * so `"newMessage"` sees them too.
 *
 * Each update carries a `state` object for middleware to leave things in.
 * `context` exposes `chatId`, `chat`, `getChat()`, `inputChat` and `client`
 * without changing TL fields or the second argument, `next()`.
 * `chat` uses attached entities; only `getChat()` may fetch a missing chat.
 * Throws go to {@link catch}, or to the client's error handler.
 *
 * `client.addEventHandler` keeps working and runs before this chain; a
 * `StopPropagation` there ends that loop only.
 *
 * @example
 * ```ts
 * client.updates.use(async (update, next) => {
 *     const started = Date.now();
 *     await next();
 *     console.log(`${update.className} handled in ${Date.now() - started}ms`);
 * });
 *
 * client.updates.on("newChannelMessage", (update) => {
 *     console.log(update.message.id);
 * }, { chats: ["durov"] });
 *
 * client.updates.on(new NewMessage({ pattern: /^\/start/ }), (event) =>
 *     event.message.reply({ message: "hi" }));
 *
 * const stop = client.updates.watch("obitoscasino", (update) =>
 *     console.log(update.message.id));
 * ```
 * @category Updates
 */
export class ClientUpdates {
    private readonly chain: HandlerChain;
    private readonly watches = new Set<ChannelWatch>();
    private blockedAuthorization?: Error;

    constructor(private readonly client: TelegramClient) {
        this.chain = new HandlerChain(client);
    }

    /**
     * Adds a middleware to the end of the chain. It sees every update, so this
     * is the place for logging, timing or authentication.
     *
     * @param middleware - see {@link UpdateMiddleware}.
     * @returns A function that removes it.
     * @example
     * ```ts
     * client.updates.use(async (update, next) => {
     *     update.state.user = await db.findUser(update);
     *     await next();
     * });
     * ```
     */
    use<T = any>(middleware: UpdateMiddleware<T>): Unsubscribe {
        this.checkSubscribable();
        if (typeof middleware !== "function") throw new TypeError("Update middleware must be a function");
        this.chain.add(middleware);
        return () => this.chain.remove(middleware);
    }

    /**
     * Handles updates of the given raw names, or the events of a builder.
     *
     * A raw name gives the original update typed as its schema class; a
     * builder gives that builder's event object, as `addEventHandler` does. An
     * array of handlers runs in order, each deciding with `next()` whether the
     * rest of them run.
     *
     * @param names - Raw update names, or an event builder.
     * @param handler - One handler or an ordered array of them.
     * @param options - Chat and predicate filters, see {@link OnOptions}.
     * @returns A function that removes the handler.
     * @example
     * ```ts
     * client.updates.on("newChannelMessage", (update) => console.log(update.message.id));
     * client.updates.on(["newMessage", "newChannelMessage"], handler);
     * client.updates.on("botCallbackQuery", [checkAuth, handleClick]);
     * client.updates.on("newChannelMessage", handler, { chats: ["durov"] });
     * client.updates.on(new NewMessage({}), (event) => event.message.reply({ message: "hi" }));
     * ```
     */
    on<Name extends UpdateName>(
        names: Name | Name[],
        handler:
            | UpdateMiddleware<UpdateOf<Name>>
            | UpdateMiddleware<UpdateOf<Name>>[],
        options?: OnOptions,
    ): Unsubscribe;
    on<T = any>(
        builder: EventBuilder,
        handler: UpdateMiddleware<T> | UpdateMiddleware<T>[],
        options?: OnOptions,
    ): Unsubscribe;
    on(
        target: UpdateName | UpdateName[] | EventBuilder,
        handler: UpdateMiddleware | UpdateMiddleware[],
        options: OnOptions = {},
    ): Unsubscribe {
        const handle = compose(handler);
        const filter = new UpdateFilter(this.chain, options);
        const isBuilder = typeof target !== "string" && !Array.isArray(target);
        const middleware = isBuilder ? forEvents(this.chain, target, filter, handle) : forNames(target, filter, handle);
        this.checkSubscribable();
        this.chain.register(middleware, [handler].flat(), options.independent);
        return () => this.chain.remove(middleware);
    }

    /**
     * Handles updates from the given chats and polls channel differences.
     *
     * Registration is synchronous and may precede `start()`. Channels resume
     * from their saved pts after reconnect; unsubscribing releases their polling slot.
     * All channels share `channelPollRequestInterval` and `channelPollConcurrency`,
     * including channel initialization and difference pages. More channels increase
     * delay; server timeouts are minimum intervals, not delivery deadlines.
     * Without a server timeout, polling uses `channelPollInterval` (1000 ms by default).
     * Flood waits pause the shared budget. Inspect {@link polling} for queue delays.
     * Delayed polling may interrupt passive delivery from channels you have not joined;
     * differences resume while server history is available. No channel-count cap is imposed.
     * Expired history yields the latest messages and a `"gap"` update; `backfill`
     * fetches up to that many messages of the gap first.
     * Messages recovered from differences use synthetic updates with `pts = ptsCount = 0`.
     *
     * Read `update.context.chat` or await `update.context.getChat()` for the source chat.
     * Chat information is absent for updates without a peer.
     * Permanent authorization failures suspend polling and reach `catch` once.
     * Polling resumes after login or a successful `updates.getState` call; see {@link authorizationError}.
     *
     * @param chats - Chats to listen to: usernames, ids or entities.
     * @param handler - Optional handler; without it only the subscription is kept.
     * @param options - Which updates to handle, see {@link WatchOptions}.
     * @returns A function that stops watching and removes the handler.
     * @example
     * ```ts
     * const stop = client.updates.watch(
     *     ["obitoscasino", "toporlive"],
     *     (update) => console.log(update.message.id),
     * );
     * stop();
     * ```
     */
    watch(
        chats: EntityLike | EntityLike[],
        handler?: UpdateMiddleware<UpdateOf<"newMessage" | "newChannelMessage">> | UpdateMiddleware<UpdateOf<"newMessage" | "newChannelMessage">>[],
        options?: WatchOptions & { events?: undefined },
    ): Unsubscribe;
    watch<Name extends UpdateName>(
        chats: EntityLike | EntityLike[],
        handler: UpdateMiddleware<UpdateOf<Name>> | UpdateMiddleware<UpdateOf<Name>>[],
        options: WatchOptions & { events: Name | Name[] },
    ): Unsubscribe;
    watch<T = any>(
        chats: EntityLike | EntityLike[],
        handler?: UpdateMiddleware<T> | UpdateMiddleware<T>[],
        options?: WatchOptions,
    ): Unsubscribe;
    watch(
        chats: EntityLike | EntityLike[],
        handler?: UpdateMiddleware | UpdateMiddleware[],
        options: WatchOptions = {},
    ): Unsubscribe {
        this.checkSubscribable();
        const backfill = options.backfill ?? 0;
        if (!Number.isSafeInteger(backfill) || backfill < 0) {
            throw new RangeError("backfill must be a non-negative safe integer");
        }
        const wanted = isArrayLike(chats)
            ? (chats as EntityLike[])
            : [chats as EntityLike];
        const events = options.events ?? ["newMessage", "newChannelMessage"];
        const { func, independent } = options;
        const offHandler = handler && this.on(events as UpdateName[], handler as UpdateMiddleware, { chats: wanted, func, independent });
        const watch = new ChannelWatch(this.client, wanted, backfill, (error) => this.chain.report(error));
        this.watches.add(watch);
        void watch.start();

        return () => {
            if (!this.watches.delete(watch)) return;
            offHandler?.();
            watch.stop();
        };
    }

    /** @hidden */
    _pause(): void {
        for (const watch of this.watches) watch.pause();
    }

    /** @hidden */
    _resume(): void {
        if (this.blockedAuthorization) return;
        const watched = new Set(this.client.updateManager.watchedChannelIds());
        for (const watch of this.watches) watch.resume(watched);
    }

    /** Permanent authorization error that suspended polling; cleared after successful authorization. */
    get authorizationError(): Error | undefined {
        return this.blockedAuthorization;
    }

    /** @hidden */
    _suspendAuthorization(error: unknown): boolean {
        const code = (error as { errorMessage?: string })?.errorMessage ?? "";
        if (!LOST_AUTHORIZATION.has(code)) return false;
        if (!this.blockedAuthorization) {
            this.blockedAuthorization = error as Error;
            this._pause();
            const wasSignedIn = this.client._selfInputPeer || this.client.updateManager.wasSignedIn;
            const level = code === "AUTH_KEY_UNREGISTERED" ? "debug" : "warn";
            if (wasSignedIn) void this.chain.report(error as Error);
            else this.client._log[level](`Updates wait for authorization: ${code}`);
        }
        return true;
    }

    /** @hidden */
    _resumeAuthorization(): void {
        if (this.client._destroyed) return;
        this.blockedAuthorization = undefined;
        this._resume();
        void this.client.updateManager.catchUp();
    }

    /** Ids of channels registered for polling by {@link watch}, including pending initialization. */
    get watched(): string[] {
        return this.client.updateManager.watchedChannelIds();
    }

    /** Shared polling load and per-channel request timing; returns a detached snapshot. */
    get polling(): ChannelPollingState {
        return this.client.updateManager.polling;
    }

    /** Removes a middleware or handler from the chain. */
    off(middleware: UpdateMiddleware): void {
        this.chain.removeHandler(middleware);
    }

    /** Installs the handler for anything thrown inside the chain. */
    catch(handler: (error: Error, update?: AnyUpdate) => unknown): this {
        this.chain.onError = handler;
        return this;
    }

    /** Registered chain handlers followed by independent subscriptions. */
    get handlers(): readonly UpdateMiddleware[] {
        return this.chain.all;
    }

    /** @hidden */
    _destroy(): void {
        for (const watch of this.watches) watch.stop();
        this.watches.clear();
        this.chain.clear();
        this.blockedAuthorization = undefined;
    }

    /** A copy of the local update state: `pts`, `qts`, `date` and `seq`. */
    get state(): UpdateState | undefined {
        const state = this.client.updateManager.state;
        return state ? { ...state } : undefined;
    }

    /** Fetches everything missed since the last known state. */
    async catchUp(): Promise<void> {
        await this.client.updateManager.catchUp();
    }

    /** Delivers a local update without changing protocol checkpoints. In sequential mode, do not await this inside a handler. */
    async dispatch(
        update: AnyUpdate,
        peers?: ReadonlyMap<string, Api.TypeUser | Api.TypeChat>,
    ): Promise<void> {
        if (this.client._destroyed) throw new Error("Cannot dispatch through a destroyed client");
        if (peers) Object.assign(update, { _entities: new Map(peers) });
        await this.client._updateDispatcher.dispatch(update);
    }

    async _dispatch(update: AnyUpdate): Promise<void> {
        if (update instanceof UpdateConnectionState && update.state === UpdateConnectionState.connected) this._resume();
        if (!this.chain.isEmpty) await this.chain.run(prepareUpdate(this.client, update));
    }

    private checkSubscribable(): void {
        if (this.client._destroyed) throw new Error("Cannot subscribe to a destroyed client");
    }
}
