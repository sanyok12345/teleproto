import { DcAddressBook as AddressBook } from "../../network/dc/addresses/DcAddressBook";
import { DC_PORT, type DcAddress } from "../../network/dc/addresses/builtInAddresses";

export type { DcAddressBookOptions } from "../../network/dc/addresses/DcAddressBook";
export {
    DC_PORT,
    PROD_DC_IPV4,
    PROD_DC_IPV6,
    TEST_DC_IPV4,
    TEST_DC_IPV6,
    WEBSOCKET_DC_HOSTS,
    isTestDcAddress,
    webSocketDcAddress,
} from "../../network/dc/addresses/builtInAddresses";
export type { DcAddress } from "../../network/dc/addresses/builtInAddresses";

/** The addresses of the data centers, with the methods of version 1.237. */
export class DcAddressBook extends AddressBook {
    private readonly failures = new Map<string, number>();

    cdn(dcId: number): DcAddress | undefined {
        return this.isCdn(dcId) ? this.resolve(dcId) : undefined;
    }

    next(dcId: number, current: string): DcAddress {
        this.pick(dcId, false, { first: { id: dcId, ipAddress: current, port: DC_PORT }, isLast: true }).health.failed();
        return this.resolve(dcId);
    }

    fail(dcId: number, media: boolean): number {
        this.pick(dcId, media).health.failed();
        const place = `${dcId}:${media}`;
        const count = (this.failures.get(place) ?? 0) + 1;
        this.failures.set(place, count);
        return count;
    }
}
