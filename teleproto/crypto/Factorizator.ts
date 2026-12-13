import bigInt = require("big-integer");
import { crypto } from "../platform";
import { toNativeBigInt } from "../platform/bigInt";

export class Factorizator {
    static gcd(a: bigInt.BigInteger, b: bigInt.BigInteger) {
        return bigInt(crypto.gcd(toNativeBigInt(a), toNativeBigInt(b)));
    }

    static factorize(pq: bigInt.BigInteger) {
        const { p, q } = crypto.factor(toNativeBigInt(pq));
        return p < q
            ? { p: bigInt(p), q: bigInt(q) }
            : { p: bigInt(q), q: bigInt(p) };
    }
}
