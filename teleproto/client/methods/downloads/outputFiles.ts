import bigInt = require("big-integer");
import { OutFile } from "../../../define";
import { Buffer, fs } from "../../../platform";
import { pathInDirectory } from "../../files/download/pathInDirectory";
import { openTarget } from "../../files/download/sinks";

export async function saveWhole(data: Buffer, outputFile?: OutFile): Promise<Buffer | string | undefined> {
    const target = await openTarget(outputFile, data.length);
    try {
        await target.write(0, data);
        return await target.close();
    } catch (error) {
        await target.abort();
        throw error;
    }
}

export function getProperFilename(
    file: OutFile | undefined,
    fileType: string,
    extension: string,
    date: number,
    fileId: bigInt.BigInteger
) {
    if (typeof file !== "string" || !fs.isDirectory(file)) return file;
    return pathInDirectory(file, fileType + date, extension, fileId.toString());
}
