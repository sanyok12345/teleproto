import os from "node:os";

export function deviceModel(): string {
    return os.type().toString();
}

export function systemVersion(): string {
    return os.release().toString();
}

export function isDarwin(): boolean {
    return os.platform() === "darwin";
}
