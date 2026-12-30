import { AuthKey } from "../crypto/AuthKey";
import { Buffer } from "../platform";
import { Reader } from "../tl/binary/Reader";
import { BaseSession, type MemorySessionOptions } from "./BaseSession";

const VERSION = "1";
const IPV4_STRING_LENGTH = 352;
const MAX_ADDRESS_LENGTH = 100;

/**
 * Session that is saved as a string, for when you don't want to create any files.
 *
 * The string contains only what is needed to connect and to sign in: the data center, its address and the auth key.
 * To store it in another form, assign your own functions to `StringSession.encode` and `StringSession.decode`.
 */
export class StringSession extends BaseSession {
    _key?: Buffer;
    private _loaded = false;

    /**
     * @param session - The string returned by `session.save()`. Omit it to start a new session.
     */
    constructor(session?: string, options?: MemorySessionOptions) {
        super(options);
        if (!session) return;
        if (session[0] !== VERSION) throw new Error("Not a valid string");
        const encoded = session.slice(1);
        const reader = new Reader(StringSession.decode(encoded));
        this._dcId = reader.readByte();
        this._serverAddress = encoded.length === IPV4_STRING_LENGTH ? readIpV4(reader) : readAddress(reader);
        this._port = reader.read(2).readUInt16BE(0);
        const key = reader.read(-1);
        this._key = Buffer.alloc(key.length, key);
    }

    static encode(x: Buffer) {
        return x.toString("base64");
    }

    static decode(x: string): Buffer {
        return Buffer.from(x, "base64");
    }

    async load() {
        if (this._loaded) return;
        this._loaded = true;
        if (!this._key) return;
        this._authKey = new AuthKey();
        await this._authKey.setKey(this._key);
    }

    save() {
        const { dcId, serverAddress, port } = this;
        const key = this.authKey?.getKey();
        if (!key || !serverAddress || !port) return "";
        const address = Buffer.from(serverAddress);
        const parts = [Buffer.from([dcId]), uint16(address.length), address, uint16(port), key];
        return VERSION + StringSession.encode(Buffer.concat(parts));
    }

    delete() {
        this._loaded = false;
        this._key = undefined;
        super.delete();
    }
}

function readAddress(reader: Reader): string {
    const length = reader.read(2).readUInt16BE(0);
    if (length <= MAX_ADDRESS_LENGTH) return reader.read(length).toString();
    reader.offset -= 2;
    return readIpV6(reader);
}

function readIpV4(reader: Reader): string {
    return reader.read(4).join(".");
}

function readIpV6(reader: Reader): string {
    const groups = reader.read(16).toString("hex").match(/.{4}/g)!;
    return groups
        .map((group) => group.replace(/^0+/, ""))
        .join(":")
        .replace(/:{2,}/g, "::");
}

function uint16(value: number): Buffer {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(value, 0);
    return bytes;
}
