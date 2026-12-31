import bigInt = require("big-integer");
import {
    generateRandomBytes,
    modExp,
    readBigIntFromBuffer,
    readBufferFromBigInt,
    sha1,
} from "../Helpers";
import { Buffer, crypto } from "../platform";
import { serializeBytes } from "../tl/binary/serialize";

const PAYLOAD_LENGTH = 255;
const DIGEST_LENGTH = 20;
const CIPHER_LENGTH = 256;

export interface ServerKey {
    fingerprint: bigInt.BigInteger;
    n: bigInt.BigInteger;
    e: number;
}

export type ServerKeys = Map<string, Omit<ServerKey, "fingerprint">>;

export type FindServerKey = (offered: bigInt.BigInteger[]) => Promise<ServerKey | undefined>;

export const _serverKeys: ServerKeys = new Map([
    ["-3414540481677951611", {
        n: bigInt(
            "2937959817066933702298617714945612856538843112005886376816255642404751219133084745514657634448776440866" +
            "1701890505066208632169112269581063774293102577308490531282748465986139880977280302242772832972539403531" +
            "3160108704012876427630091361567343395380424193887227773571344877461690935390938502512438971889287359033" +
            "8945177273024525306296338410881284207988753897636046529094613963869149149606209957083647645485599631919" +
            "2747663615955633778034897140982517446405334423701359108810182097749467210509584293428076654573384828809" +
            "574217079944388301239431309115013843331317877374435868468779972014486325557807783825502498215169806323"
        ),
        e: 65537,
    }],
    ["-5595554452916591101", {
        n: bigInt(
            "2534288944884041556497168959071347320689884775908477905258202659454602246385394058588521595116849196570822" +
            "26493991806038180742006204637761354248846321625124031637930839216416315647409595294193595958529411668489405859523" +
            "37613333022396096584117954892216031229237302943701877588456738335398602461675225081791820393153757504952636234951" +
            "32323782003654358104782690612092797248736680529211579223142368426126233039432475078545094258975175539015664775146" +
            "07193514399690599495696153028090507215003302390050778898553239175099482557220816446894421272976054225797071426466" +
            "60768825302832201908302295573257427896031830742328565032949"
        ),
        e: 65537,
    }],
]);

/** Finds the first known key among the ones that a server offers. */
export async function findServerKey(offered: bigInt.BigInteger[], known = _serverKeys): Promise<ServerKey | undefined> {
    const fingerprint = offered.find((value) => known.has(value.toString()));
    return fingerprint && { fingerprint, ...known.get(fingerprint.toString())! };
}

/**
 * Encrypts data with the server key of the given fingerprint in the way Telegram requires: `sha1(data) + data + padding`.
 * @param fingerprint the fingerprint of the RSA key.
 * @param data the data to be encrypted.
 * @returns the cipher text, or `undefined` if no key with this fingerprint is known.
 */
export async function encrypt(fingerprint: bigInt.BigInteger, data: Buffer): Promise<Buffer | undefined> {
    const key = _serverKeys.get(fingerprint.toString());
    if (!key) return undefined;
    const padding = generateRandomBytes(PAYLOAD_LENGTH - DIGEST_LENGTH - data.length);
    const payload = readBigIntFromBuffer(Buffer.concat([await sha1(data), data, padding]), false);
    return readBufferFromBigInt(modExp(payload, bigInt(key.e), key.n), CIPHER_LENGTH, false);
}

export async function addServerKey(pem: string, keys = _serverKeys): Promise<bigInt.BigInteger> {
    const { n, e } = crypto.rsaPublicKey(pem);
    const digest = await sha1(Buffer.concat([serializeBytes(n), serializeBytes(e)]));
    const fingerprint = readBigIntFromBuffer(digest.subarray(12, 20), true, true);
    keys.set(fingerprint.toString(), { n: readBigIntFromBuffer(n, false), e: readBigIntFromBuffer(e, false).toJSNumber() });
    return fingerprint;
}
