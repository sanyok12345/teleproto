import { untilAborted } from "./untilAborted";

export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    try {
        return await untilAborted(Promise.race([promise, timeout]), signal);
    } finally {
        clearTimeout(timer);
    }
}
