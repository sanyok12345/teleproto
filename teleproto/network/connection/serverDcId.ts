const TEST_DC_OFFSET = 10_000;

export function serverDcId(dcId: number, isTest: boolean, isMedia = false): number {
    const id = isTest ? Math.abs(dcId) + TEST_DC_OFFSET : Math.abs(dcId);
    return isMedia || dcId < 0 ? -id : id;
}
