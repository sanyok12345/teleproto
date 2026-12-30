import type { AuthKey } from "../crypto/AuthKey";
import type { EntityLike } from "../define";
import { Api } from "../tl";

export interface StoredUpdateState {
    pts: number;
    qts: number;
    date: number;
    seq: number;
    channels: Record<string, number>;
    /** Last delivered message ID per channel, so a channel gap delivers only newer messages. */
    channelMessageIds?: Record<string, number>;
    /** Channels whose missed updates were still being fetched. */
    pendingChannels?: string[];
}

/** Base of all sessions. Extend {@link MemorySession} to store a session in your own way. */
export abstract class Session {
    /** Sets the data center to connect to: its ID, address and port. */
    abstract setDC(dcId: number, serverAddress: string, port: number): void;

    /** The ID of the current data center. */
    abstract get dcId(): number;

    /** The server address to connect to. */
    abstract get serverAddress(): string;

    /** The port to connect to. */
    abstract get port(): number;

    private __testServers = false;

    /**
     * Whether this session is bound to Telegram's test environment.
     * Sessions are not portable between test and production.
     */
    get testServers(): boolean {
        return this.__testServers;
    }
    set testServers(value: boolean) {
        this.__testServers = value;
    }

    /** The auth key of the current data center, or `undefined` if a new one should be generated. */
    abstract get authKey(): AuthKey | undefined;
    abstract set authKey(value: AuthKey | undefined);

    /** Called before using the session. */
    abstract load(): Promise<void>;

    /** Sets the auth key of a data center, the current one if `dcId` is omitted. */
    abstract setAuthKey(authKey?: AuthKey, dcId?: number): void;

    /** Returns the auth key of a data center, of the current one if `dcId` is omitted. */
    abstract getAuthKey(dcId?: number): AuthKey | undefined;

    /**
     * Turns the given key into an input peer, such as {@link Api.InputPeerUser}, or throws if it is not known.
     * The library calls it before asking Telegram, e.g. for an ID or a cached username, to avoid extra requests.
     */
    abstract getInputEntity(key: EntityLike): Api.TypeInputPeer | Promise<Api.TypeInputPeer>;

    /**
     * Returns the update state saved by {@link setUpdateState}, if any.
     */
    getUpdateState(): StoredUpdateState | undefined {
        return undefined;
    }

    /**
     * Persists the update state (common pts/qts/date/seq and per-channel pts)
     * so the client can fetch updates missed while it was offline.
     */
    setUpdateState(_state: StoredUpdateState | undefined): void {}

    /**
     * Frees the resources of the session, if it has any. The client does not call it:
     * call it yourself after `client.destroy()`.
     */
    abstract close(): void;

    /** Called whenever important properties change. Should save the session. */
    abstract save(): void | string;

    /** Called upon `client.logOut()`. Should delete the saved data, it is not valid anymore. */
    abstract delete(): void | Promise<void>;

    /**
     * Saves whatever is relevant (e.g. ID and access hash) of the users and chats in a TL object or a list.
     * May be asynchronous; the library awaits the result where possible,
     * and a storage failure never fails the request that produced it.
     */
    abstract processEntities(tlo: any): void | Promise<void>;
}
