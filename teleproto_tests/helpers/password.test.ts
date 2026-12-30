import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import bigInt from "big-integer";
import { expect, test } from "vitest";
import { Api, password as passwords } from "../../teleproto";
import { modPow } from "../../teleproto/platform/crypto";

const PRIME = BigInt(
    "0xc71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c37" +
        "20fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4" +
        "a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4" +
        "e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b"
);
const sha256 = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const numberOf = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
const bytesOf = (value: bigint) => Buffer.from(value.toString(16).padStart(512, "0"), "hex");

const algorithm = (fields: object = {}) =>
    new Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow({ salt1: randomBytes(16), salt2: randomBytes(16), g: 3, p: bytesOf(PRIME), ...fields });

const question = (currentAlgo: Api.TypePasswordKdfAlgo, srp_B: Buffer) =>
    new Api.account.Password({ currentAlgo, srp_B, srpId: bigInt(7), secureRandom: Buffer.alloc(1) } as ConstructorParameters<typeof Api.account.Password>[0]);

function verifierOf({ salt1, salt2, g }: ReturnType<typeof algorithm>, password: string): bigint {
    const hash = sha256(salt2, sha256(salt1, Buffer.from(password), salt1), salt2);
    return modPow(BigInt(g), numberOf(sha256(salt2, pbkdf2Sync(hash, salt1, 100_000, 64, "sha512"), salt2)), PRIME);
}

function serverOf(algo: ReturnType<typeof algorithm>, verifier: bigint) {
    const secret = numberOf(randomBytes(256));
    const g = bytesOf(BigInt(algo.g));
    const B = bytesOf((numberOf(sha256(algo.p, g)) * verifier + modPow(BigInt(algo.g), secret, PRIME)) % PRIME);
    const accepts = ({ A, M1 }: Api.InputCheckPasswordSRP) => {
        const shared = modPow((numberOf(A) * modPow(verifier, numberOf(sha256(A, B)), PRIME)) % PRIME, secret, PRIME);
        const group = sha256(g).map((byte, index) => byte ^ sha256(algo.p)[index]);
        return sha256(group, sha256(algo.salt1), sha256(algo.salt2), A, B, sha256(bytesOf(shared))).equals(M1);
    };
    return { B, accepts };
}

test("the server accepts the right password and no other", async () => {
    for (const g of [3, 4, 7]) {
        const algo = algorithm({ g });
        const server = serverOf(algo, verifierOf(algo, "пароль"));
        expect(server.accepts(await passwords.computeCheck(question(algo, server.B), "пароль"))).toBe(true);
        expect(server.accepts(await passwords.computeCheck(question(algo, server.B), "wrong"))).toBe(false);
    }
});

test("a new password becomes the verifier the server keeps", async () => {
    const algo = algorithm();
    expect(numberOf(await passwords.computeDigest(algo, "new"))).toBe(verifierOf(algo, "new"));
});

test("unsafe parameters are refused", async () => {
    const B = bytesOf(PRIME - 5n);
    const check = (algo: Api.TypePasswordKdfAlgo, srp_B = B) => passwords.computeCheck(question(algo, srp_B), "any");
    await expect(check(algorithm({ g: 2 }))).rejects.toThrow("bad /g in password");
    await expect(check(algorithm({ p: bytesOf(PRIME - 2n) }))).rejects.toThrow("bad /g in password");
    await expect(check(algorithm(), Buffer.alloc(256))).rejects.toThrow("bad b in check");
    await expect(check(algorithm(), bytesOf(PRIME))).rejects.toThrow("bad b in check");
    await expect(check(new Api.PasswordKdfAlgoUnknown())).rejects.toThrow("Unsupported password algorithm");
    await expect(passwords.computeDigest(algorithm({ g: 2 }), "any")).rejects.toThrow("bad p/g in password");
});
