import { SecurityError } from "../errors/Common";
import { crypto } from "../platform";

const PRIME_BITS = 2048n;
const VALUE_MARGIN = 1n << (PRIME_BITS - 64n);
const GENERATOR_RESIDUES: Record<number, [bigint, bigint[]]> = {
    2: [8n, [7n]],
    3: [3n, [2n]],
    4: [1n, [0n]],
    5: [5n, [1n, 4n]],
    6: [24n, [19n, 23n]],
    7: [7n, [3n, 5n, 6n]],
};
const knownSafePrimes = new Set<bigint>([
    BigInt(
        "0x" +
        "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f" +
        "48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c37" +
        "20fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f64" +
        "2477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4" +
        "a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754" +
        "fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4" +
        "e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f" +
        "0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b"
    ),
]);

export function isDhValueInRange(value: bigint, prime: bigint): boolean {
    return value > VALUE_MARGIN && value < prime - VALUE_MARGIN;
}

export function checkDhPrime(prime: bigint, g: number): void {
    if (prime >> (PRIME_BITS - 1n) !== 1n) {
        throw new SecurityError("dh_prime is not a 2048-bit number");
    }
    const residues = GENERATOR_RESIDUES[g];
    if (!residues || !residues[1].includes(prime % residues[0])) {
        throw new SecurityError(`g = ${g} does not generate a subgroup of prime order`);
    }
    if (knownSafePrimes.has(prime)) return;
    if (!crypto.isSafePrime(prime)) throw new SecurityError("dh_prime is not a safe prime");
    knownSafePrimes.add(prime);
}
