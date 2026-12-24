import { MemorySession } from "./Memory";
import type { StoredUpdateState } from "./Abstract";
import { AuthKey } from "../crypto/AuthKey";
import bigInt from "big-integer";
import { Buffer, fs, storage } from "../platform";
import { Api } from "../tl";
import { getPeerId, resolveId } from "../Utils";

class JsonStore {
    constructor(private readonly area: Storage) {}

    get(key: string): any {
        const value = this.area.getItem(key);
        if (value === null) return null;
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }

    set(key: string, value: unknown): void {
        this.area.setItem(key, value === undefined || typeof value === "function" ? String(value) : JSON.stringify(value));
    }

    remove(key: string): void {
        this.area.removeItem(key);
    }

    each(visit: (key: string, value: any) => boolean | void): void {
        for (let i = 0, count = this.area.length; i < count; i++) {
            const key = this.area.key(i);
            if (key !== null && visit(key, this.get(key)) === false) return;
            if (count > this.area.length) {
                count--;
                i--;
            }
        }
    }
}

/**
 * Persistent session that stores auth keys and entity data on disk using `node-localstorage`.
 *
 * Accepts an absolute path or a directory relative to the working directory.
 * Reuses an existing legacy directory when the absolute target is absent.
 * Suitable for long-running server applications where session data must survive restarts.
 *
 * @example
 * ```ts
 * const session = new StoreSession("my_session");
 * const client = new TelegramClient(session, apiId, apiHash, {});
 * ```
 */
export class StoreSession extends MemorySession {
    private readonly sessionName: string;
    private store: JsonStore;

    constructor(sessionName: string, divider = ":") {
        super();
        if (sessionName === "session") {
            throw new Error(
                "Session name can't be 'session'. Please use a different name."
            );
        }
        const directory = fs.resolve(sessionName);
        const legacyDirectory = fs.resolve("./" + sessionName);
        this.store = new JsonStore(
            storage.open(fs.isAbsolute(sessionName) && !fs.exists(directory) && fs.exists(legacyDirectory)
                ? legacyDirectory
                : directory)
        );
        if (divider == undefined) {
            divider = ":";
        }
        this.sessionName = sessionName + divider;
    }

    async load() {
        let authKey = this.store.get(this.sessionName + "authKey");
        if (authKey && typeof authKey === "object") {
            this._authKey = new AuthKey();
            if ("data" in authKey) {
                authKey = Buffer.from(authKey.data);
            }
            await this._authKey.setKey(authKey);
        }

        const updateState = this.store.get(this.sessionName + "updateState");
        if (updateState && typeof updateState === "object") this._updateState = updateState;

        const dcId = this.store.get(this.sessionName + "dcId");
        if (dcId) {
            this._dcId = dcId;
        }

        const port = this.store.get(this.sessionName + "port");
        if (port) {
            this._port = port;
        }
        const serverAddress = this.store.get(
            this.sessionName + "serverAddress"
        );
        if (serverAddress) {
            this._serverAddress = serverAddress;
        }
        const testServers = this.store.get(this.sessionName + "testServers");
        if (testServers != null) {
            super.testServers = !!testServers;
        }

        // Reload cached per-DC (non-main) auth keys so we don't have to do a
        // fresh DH handshake every process start.
        const dcKeys = this.store.get(this.sessionName + "dcAuthKeys");
        if (dcKeys && typeof dcKeys === "object") {
            for (const [k, v] of Object.entries(dcKeys)) {
                const id = Number(k);
                if (!Number.isFinite(id) || !v || typeof v !== "object") continue;
                let buf: Buffer | undefined;
                if (Buffer.isBuffer(v)) buf = v as Buffer;
                else if ("data" in (v as any)) buf = Buffer.from((v as any).data);
                if (!buf) continue;
                const key = new AuthKey();
                await key.setKey(buf);
                this._dcAuthKeys.set(id, key);
            }
        }
    }

    setAuthKey(authKey?: AuthKey, dcId?: number) {
        super.setAuthKey(authKey, dcId);
        if (dcId !== undefined && dcId !== this._dcId) {
            this._saveDcAuthKeys();
        }
    }

    setDC(dcId: number, serverAddress: string, port: number) {
        super.setDC(dcId, serverAddress, port);
        this.store.set(this.sessionName + "dcId", dcId);
        this.store.set(this.sessionName + "port", port);
        this.store.set(this.sessionName + "serverAddress", serverAddress);
        this.store.set(this.sessionName + "authKey", this._authKey?.getKey());
        this._saveDcAuthKeys();
    }

    set testServers(value: boolean) {
        super.testServers = value;
        this.store.set(this.sessionName + "testServers", value);
    }

    get testServers() {
        return super.testServers;
    }

    set authKey(value: AuthKey | undefined) {
        this._authKey = value;
        this.store.set(this.sessionName + "authKey", value?.getKey());
    }

    get authKey() {
        return this._authKey;
    }

    setUpdateState(state: StoredUpdateState | undefined) {
        super.setUpdateState(state);
        if (state) this.store.set(this.sessionName + "updateState", state);
        else this.store.remove(this.sessionName + "updateState");
    }

    private _saveDcAuthKeys() {
        const snapshot: Record<string, Buffer | undefined> = {};
        for (const [id, k] of this._dcAuthKeys) {
            const raw = k.getKey();
            if (raw) snapshot[String(id)] = raw;
        }
        this.store.set(this.sessionName + "dcAuthKeys", snapshot);
    }

    delete() {
        const keys: string[] = [];
        this.store.each((key) => {
            if (key.startsWith(this.sessionName)) keys.push(key);
        });
        for (const key of keys) this.store.remove(key);
        super.delete();
    }

    processEntities(tlo: any) {
        const rows = this._entitiesToRows(tlo);
        if (!rows) {
            return;
        }
        for (const row of rows) {
            this.store.set(this.sessionName + row[0], row);
        }
    }

    getEntityRowsById(
        id: string | bigInt.BigInteger,
        exact: boolean = true
    ): any {
        const key = id.toString();
        const row = this.store.get(this.sessionName + key);
        if (row) return row;
        if (key.startsWith("-")) {
            const [channelId, kind] = resolveId(bigInt(key));
            return kind === Api.PeerChannel ? this.getChannelRow(channelId) : row;
        }
        if (exact) return row;
        return this.store.get(this.sessionName + "-" + key) ?? this.getChannelRow(bigInt(key));
    }

    private getChannelRow(channelId: bigInt.BigInteger): any {
        return this.store.get(this.sessionName + getPeerId(new Api.PeerChannel({ channelId })))
            ?? this.store.get(this.sessionName + "-100" + channelId);
    }

    getEntityRowsByPhone(phone: string) {
        return this.findEntityRow((row) => row[3] === phone);
    }

    getEntityRowsByUsername(username: string) {
        return this.findEntityRow((row) => row[2] === username.toLowerCase());
    }

    getEntityRowsByName(name: string) {
        return this.findEntityRow((row) => row[4] === name);
    }

    private findEntityRow(matches: (row: string[]) => boolean): string[] | undefined {
        let result: string[] | undefined;
        this.store.each((key, row) => {
            if (Array.isArray(row) && row.length >= 5 &&
                key === this.sessionName + row[0] && matches(row)) {
                result = row;
                return false;
            }
        });
        return result;
    }
}
