import { FilePartMissingError } from "../../../errors";
import { _resaveUploadedParts } from "../../methods/uploads";
import type { Rule } from "../Call";

const ALL_PARTS = new Set(["MD5_CHECKSUM_INVALID", "FILE_PART_0_MISSING"]);

export const missingFileParts: Rule = async (error, call) => {
    const { client, request, control } = call;
    const part = ALL_PARTS.has(error.errorMessage) ? "all" : error instanceof FilePartMissingError ? error.value : undefined;
    if (part === undefined || part === call.resavedPart) return false;
    call.resavedPart = part;
    return control.wait(_resaveUploadedParts(client, request, part));
};
