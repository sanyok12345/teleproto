export const kDcShift = 10000;

export const kConfigDcShift = 0x01;
export const kLogoutDcShift = 0x02;
export const kUpdaterDcShift = 0x03;
export const kExportDcShift = 0x04;
export const kExportMediaDcShift = 0x05;

export const kMaxMediaDcCount = 0x10;

export const kBaseDownloadDcShift = 0x10;

export const kBaseUploadDcShift = 0x20;

export const kBaseDownloadSmallDcShift = 0x30;

const TEST_DC_OFFSET = 10000;

export type ShiftedDcId = number;

export function serverDcId(dcId: number, isTest: boolean, isMedia = false): number {
    const id = isTest ? dcId + TEST_DC_OFFSET : dcId;
    return isMedia ? -id : id;
}

export function bareDcId(shiftedDcId: ShiftedDcId): number {
    return shiftedDcId % kDcShift;
}

export function shiftDcId(dcId: number, shift: number): ShiftedDcId {
    return dcId + kDcShift * shift;
}

export function getDcIdShift(shiftedDcId: ShiftedDcId): number {
    return Math.floor(shiftedDcId / kDcShift);
}

export function downloadDcId(dcId: number, index: number): ShiftedDcId {
    return shiftDcId(dcId, kBaseDownloadDcShift + index);
}

export function uploadDcId(dcId: number, index: number): ShiftedDcId {
    return shiftDcId(dcId, kBaseUploadDcShift + index);
}

export function isDownloadDcId(shiftedDcId: ShiftedDcId): boolean {
    const shift = getDcIdShift(shiftedDcId);
    return (
        shift >= kBaseDownloadDcShift &&
        shift < kBaseDownloadDcShift + kMaxMediaDcCount
    );
}

export function isUploadDcId(shiftedDcId: ShiftedDcId): boolean {
    const shift = getDcIdShift(shiftedDcId);
    return (
        shift >= kBaseUploadDcShift &&
        shift < kBaseUploadDcShift + kMaxMediaDcCount
    );
}

export function downloadSmallDcId(dcId: number, index: number): ShiftedDcId {
    return shiftDcId(dcId, kBaseDownloadSmallDcShift + index);
}

export function isDownloadSmallDcId(shiftedDcId: ShiftedDcId): boolean {
    const shift = getDcIdShift(shiftedDcId);
    return shift >= kBaseDownloadSmallDcShift && shift < kBaseDownloadSmallDcShift + kMaxMediaDcCount;
}

export function isMediaDcId(shiftedDcId: ShiftedDcId): boolean {
    return isDownloadDcId(shiftedDcId) || isUploadDcId(shiftedDcId) || isDownloadSmallDcId(shiftedDcId);
}
