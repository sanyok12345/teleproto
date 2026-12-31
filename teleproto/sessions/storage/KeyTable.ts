import { AuthKey } from "../../crypto/AuthKey";
import { Buffer } from "../../platform";
import type { Session } from "../Session";
import { StringSession } from "../StringSession";
import type { BufferedStorage } from "./BufferedStorage";

const KEY_LENGTH = 256;

export function loginOf({ dcId, serverAddress, port, authKey }: Session): string {
    const login = new StringSession();
    login.setDC(dcId, serverAddress, port);
    login.setAuthKey(authKey);
    return login.save();
}

export class KeyTable {
    private savedLogin = "";
    private savedKeys = "{}";
    private readonly ownLogins = new Set<string>();

    constructor(private readonly storage: BufferedStorage) {}

    isSaved(login: string): boolean {
        return !login || login === this.savedLogin;
    }

    async readLogin(): Promise<StringSession | undefined> {
        const text = await this.storage.get("login");
        if (!text) return undefined;
        const login = new StringSession(text);
        if (login._key?.length !== KEY_LENGTH) throw new Error("The saved login is damaged");
        await login.load();
        this.savedLogin = text;
        return login;
    }

    async readKeys(): Promise<Map<number, AuthKey>> {
        const saved = (await this.storage.getJson("keys")) ?? {};
        const keys = new Map<number, AuthKey>();
        for (const [dcId, text] of Object.entries(saved)) {
            const bytes = Buffer.from(String(text), "base64");
            if (bytes.length !== KEY_LENGTH) continue;
            const key = new AuthKey();
            await key.setKey(bytes);
            keys.set(Number(dcId), key);
        }
        this.savedKeys = JSON.stringify(saved);
        return keys;
    }

    async writeLogin(login: string): Promise<void> {
        if (this.isSaved(login)) return;
        if (!this.savedLogin) await this.refuseOthers(login);
        this.ownLogins.add(this.savedLogin).add(login);
        this.savedLogin = "";
        await this.storage.write([["login", login]]);
        this.savedLogin = login;
        this.ownLogins.clear();
    }

    setKeys(keys: Map<number, AuthKey>): void {
        const text = JSON.stringify(Object.fromEntries([...keys].map(([dcId, key]) => [dcId, key.getKey()?.toString("base64")])));
        if (text !== this.savedKeys) this.storage.set("keys", text);
        this.savedKeys = text;
    }

    forget(): void {
        this.savedLogin = "";
        this.savedKeys = "{}";
        this.ownLogins.clear();
    }

    private async refuseOthers(login: string): Promise<void> {
        const saved = await this.storage.get("login");
        if (!saved || this.ownLogins.has(saved)) return;
        const [key, savedKey] = [login, saved].map((text) => new StringSession(text)._key);
        if (!key || !savedKey?.equals(key)) throw new Error("The storage holds another login: load it, or clear the storage first");
    }
}
