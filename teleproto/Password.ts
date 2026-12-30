import { Api } from "./tl/api";
import { checkDhPrime, isDhValueInRange } from "./crypto/dhPrime";
import { bufferXor } from "./Helpers";
import { Buffer, crypto } from "./platform";

type PasswordAlgo = Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow;

const NUMBER_SIZE = 256;
const PBKDF2_ROUNDS = 100_000;

function sha256(...parts: Buffer[]): Buffer {
    return crypto.hash("sha256", Buffer.concat(parts));
}

function toNumber(bytes: Buffer): bigint {
    return BigInt(`0x${bytes.toString("hex") || "0"}`);
}

function toBytes(value: bigint): Buffer {
    return Buffer.from(value.toString(16).padStart(NUMBER_SIZE * 2, "0"), "hex");
}

function primeOf({ p, g }: PasswordAlgo, message: string): bigint {
    const prime = toNumber(p);
    try {
        checkDhPrime(prime, g);
    } catch {
        throw new Error(message);
    }
    return prime;
}

async function hashPassword({ salt1, salt2 }: PasswordAlgo, password: string): Promise<bigint> {
    const hash = sha256(salt2, sha256(salt1, Buffer.from(password, "utf-8"), salt1), salt2);
    const slowHash = await crypto.pbkdf2(hash, salt1, PBKDF2_ROUNDS, 64, "sha512");
    return toNumber(sha256(salt2, slowHash, salt2));
}

/** Hashes a new password for `account.updatePasswordSettings`. */
export async function computeDigest(algo: PasswordAlgo, password: string): Promise<Buffer> {
    const prime = primeOf(algo, "bad p/g in password");
    return toBytes(crypto.modPow(BigInt(algo.g), await hashPassword(algo, password), prime));
}

/** Proves the knowledge of `password` with SRP, for requests that take `Api.TypeInputCheckPasswordSRP`. */
export async function computeCheck(request: Api.account.Password, password: string): Promise<Api.InputCheckPasswordSRP> {
    const { currentAlgo: algo, srp_B, srpId } = request;
    if (!(algo instanceof Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow)) {
        throw new Error(`Unsupported password algorithm ${algo?.className}`);
    }
    if (!srp_B || !srpId) throw new Error(`Undefined srp_b  ${request}`);
    const p = primeOf(algo, "bad /g in password");
    const g = BigInt(algo.g);
    const B = toNumber(srp_B);
    if (B <= 0n || B >= p) throw new Error("bad b in check");

    const [pBytes, gBytes, BBytes] = [p, g, B].map(toBytes);
    const x = await hashPassword(algo, password);
    const k = toNumber(sha256(pBytes, gBytes));
    const base = (((B - k * crypto.modPow(g, x, p)) % p) + p) % p;
    if (!isDhValueInRange(base, p)) throw new Error("bad gB");

    let a: bigint;
    let A: bigint;
    do {
        a = toNumber(crypto.randomBytes(NUMBER_SIZE));
        A = crypto.modPow(g, a, p);
    } while (!isDhValueInRange(A, p));
    const ABytes = toBytes(A);
    const u = toNumber(sha256(ABytes, BBytes));
    const K = sha256(toBytes(crypto.modPow(base, a + u * x, p)));

    const group = bufferXor(sha256(pBytes), sha256(gBytes));
    const M1 = sha256(group, sha256(algo.salt1), sha256(algo.salt2), ABytes, BBytes, K);
    return new Api.InputCheckPasswordSRP({ srpId, A: ABytes, M1 });
}
