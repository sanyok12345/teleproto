import type { AuthKey } from "../crypto/AuthKey";
import type { EntityLike } from "../define";
import type { Api } from "../tl";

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

/** What the client knows of one data center. */
export interface StoredDcState {
    /** The ID of the auth key the salts belong to. */
    keyId: string;
    /** The salts Telegram expects in messages, each with the server time in seconds from which and until which it is valid. */
    salts: [validSince: number, validUntil: number, salt: string][];
}

/**
 * What the client knows of the servers. With it the next start needs one round trip less, without it nothing breaks.
 * Every part may be missing.
 */
export interface StoredConnectionState {
    /** The time on the servers and on this computer at the same moment, in seconds. */
    clock?: { server: number; local: number };
    /** The data centers by their ID. */
    dcs?: Record<string, StoredDcState>;
}

/** What the client needs from a session. Extend {@link BaseSession} to store a session in your own way. */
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

    /** Returns the state saved by {@link setConnectionState}, if any. */
    getConnectionState(): StoredConnectionState | undefined {
        return undefined;
    }

    /**
     * Keeps what the client knows of the servers for the next start, not whether it is connected.
     * It is plain JSON without secrets and may be lost at any time. The client calls this when Telegram has sent new salts,
     * about once in 30 hours for each data center. May be asynchronous.
     */
    setConnectionState(_state: StoredConnectionState | undefined): void | Promise<void> {}

    /**
     * Frees the resources of the session, if it has any. The client does not call it:
     * call it yourself after `client.destroy()`.
     */
    abstract close(): void;

    /** Called whenever important properties change. Should save the session. */
    abstract save(): void | string;

    /**
     * Saves what is not saved yet and waits for it. `client.disconnect()` calls it last, so that a session
     * that saves in the background loses nothing when the program ends. Does nothing by default.
     */
    ensureSaved(): void | Promise<void> {}

    /** Called upon `client.logOut()`. Should delete the saved data, it is not valid anymore. */
    abstract delete(): void | Promise<void>;

    /**
     * Saves whatever is relevant (e.g. ID and access hash) of the users and chats in a TL object or a list.
     * May be asynchronous; the library awaits the result where possible,
     * and a storage failure never fails the request that produced it.
     */
    abstract processEntities(tlo: any): void | Promise<void>;
}
